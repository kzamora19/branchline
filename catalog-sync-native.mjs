// Same-origin, existing administrator sessions only. No service credentials,
// no writes from demo/staging, no bypass of either application's policies.
export const nativeCatalogSyncVersion = 1;
const productionSales = "https://psoopubvdpwztzkdyifa.supabase.co";
const productionPtg = "https://agknxlowackphvwyvxge.supabase.co";
const ptgKey = "sb_publishable_kv2q3dnNQt4ij0mgkOLbQQ_S2MO9FvG";
const queuePrefix = "branchline-catalog-sync-v1:";
const codeKey = v => /^\d{1,8}$/.test(String(v??"").trim())?String(v).trim().padStart(8,"0"):"";
const readStorage = k => sessionStorage.getItem(k)??localStorage.getItem(k);
let running;
export function queueCatalogSync(profile, codes, storage=globalThis.localStorage){
  if(!profile?.dealer_id)return;
  const key=queuePrefix+profile.dealer_id;
  const next=Array.isArray(codes)?codes.map(codeKey).filter(Boolean):[];
  try{
    const old=JSON.parse(storage.getItem(key)||"[]");
    const combined=[...new Set([...(Array.isArray(old)?old.filter(x=>typeof x==="string").map(codeKey).filter(Boolean):[]),...next])];
    if(combined.length)storage.setItem(key,JSON.stringify(combined));
  }catch{/* The import itself is already committed. */}
}
export async function syncNativeCatalog({createClient,salesClient,profile,salesUrl,codes,current,loadCore=()=>import("/first-megasaver-ptg/catalog-sync-core.mjs")}){
  if(salesUrl?.replace(/\/$/,"")!==productionSales||!profile?.dealer_id||!current())return null;
  queueCatalogSync(profile,codes);
  const key=queuePrefix+profile.dealer_id;
  let pendingCodes=[];
  try{pendingCodes=JSON.parse(localStorage.getItem(key)||"[]").map(codeKey).filter(Boolean);}catch{return {pending:true,message:"Catalog synchronization queue needs review."};}
  if(!pendingCodes.length)return null;
  if(profile.role!=="admin")return {pending:true,message:"Catalog classification queued for the next administrator session."};
  if(running)return {pending:true,message:"Catalog synchronization already running."};
  running=(async()=>{
    try{
      const session=readStorage("ptg_app_session_id");
      if(!session)throw Error("Open PTG with a System Admin session to complete classification.");
      const ptg=createClient(productionPtg,ptgKey,{auth:{storageKey:"branchline-ptg-edge-auth",detectSessionInUrl:false,autoRefreshToken:false,storage:{getItem:readStorage,setItem:()=>{},removeItem:()=>{}}}});
      const {data:auth}=await ptg.auth.getSession(),token=auth.session?.access_token;
      if(!token)throw Error("PTG administrator session unavailable.");
      const checkSession=async()=>{
        if(!current()||readStorage("ptg_app_session_id")!==session)throw Error("Catalog synchronization account changed.");
      };
      const response=await fetch(productionPtg+"/functions/v1/ptg-auth",{method:"POST",headers:{
        "Content-Type":"application/json","apikey":ptgKey,"Authorization":"Bearer "+token,"x-ptg-session-id":session},body:JSON.stringify({action:"session"})});
      const verified=await response.json();
      if(!response.ok||verified.ok!==true||verified.account?.role!=="SYSTEM_ADMIN"||verified.account.mustChangePassword)throw Error("Active PTG System Admin session required.");
      const user=await salesClient.auth.getUser();
      if(user.error||user.data.user?.id!==profile.id)throw Error("Sales Tracker administrator session changed.");
      const scope=await salesClient.from("profiles").select("id,role,dealer_id,active").eq("id",profile.id).maybeSingle();
      if(scope.error||!scope.data?.active||scope.data.role!=="admin"||scope.data.dealer_id!==profile.dealer_id)throw Error("Sales Tracker administrator access required.");
      const branches=await salesClient.from("branches").select("id").eq("dealer_id",profile.dealer_id).order("id");
      if(branches.error||!branches.data?.length)throw Error("Sales Tracker branch scope unavailable.");
      const pending=JSON.parse(localStorage.getItem(key)||"[]").map(codeKey).filter(Boolean);
      if(!pending.length)return null;
      const core=await loadCore();
      if(typeof core.reconcileWithClients!=="function")throw Error("Catalog sync update unavailable.");
      await checkSession();
      const result=await core.reconcileWithClients({ptg,sales:{client:salesClient,branchIds:branches.data.map(b=>b.id)},checkSession,codes:pending});
      if(result.errors.length===0){
        const completed=new Set(pending);
        const latest=JSON.parse(localStorage.getItem(key)||"[]").filter(c=>!completed.has(c));
        if(latest.length)localStorage.setItem(key,JSON.stringify(latest));else localStorage.removeItem(key);
      }
      return {...result,pending:result.errors.length>0,message:result.errors[0]??("Catalog sync: "+result.sales+" branch records, "+result.ptg+" PTG records, "+result.srps+" standard SRPs; "+result.review+" need evidence.")};
    }catch(error){return {pending:true,message:error instanceof Error?error.message:"Catalog sync pending."};}
  })();
  try{return await running;}finally{running=undefined;}
}
