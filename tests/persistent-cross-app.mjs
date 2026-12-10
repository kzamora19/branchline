import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
const origin="https://kzamora19.github.io";
const root=process.cwd();
const roots=[
 ["/branchline/",root],
 ["/first-megasaver-ptg/",path.join(root,"integration/ptg/out")],
 ["/megaframe-studio/",path.join(root,"integration/megaframe")],
 ["/flyer-studio/",path.join(root,"integration/flyer/site")],
];
const mime={".html":"text/html",".js":"application/javascript",".mjs":"application/javascript",".css":"text/css",".json":"application/json",".png":"image/png",".svg":"image/svg+xml",".webp":"image/webp",".woff2":"font/woff2",".txt":"text/plain"};
const salesApi=process.env.SALES_QA_URL;
assert.equal(salesApi,"http://127.0.0.1:54321","Sales QA must use disposable Supabase on loopback");
const salesAnon=process.env.SALES_QA_ANON_KEY;
const salesService=process.env.SALES_QA_SERVICE_ROLE_KEY;
assert.ok(salesAnon&&salesService,"Disposable Supabase keys are required");
const salesEmail="workspace-operator@example.invalid";
const salesPassword=randomUUID()+"-Aa9!";
const salesName="Isolated Sales Operator";
const createUser=await fetch(salesApi+"/auth/v1/admin/users",{
 method:"POST",headers:{apikey:salesService,authorization:"Bearer "+salesService,"content-type":"application/json"},
 body:JSON.stringify({email:salesEmail,password:salesPassword,email_confirm:true})
});
assert.equal(createUser.status,200,"Create disposable Sales user");
const salesUser=await createUser.json();
const createProfile=await fetch(salesApi+"/rest/v1/profiles",{
 method:"POST",headers:{apikey:salesService,authorization:"Bearer "+salesService,"content-type":"application/json"},
 body:JSON.stringify({id:salesUser.id,full_name:salesName,role:"admin",active:true})
});
assert.equal(createProfile.status,201,"Create disposable Sales profile");
let salesTokenAccepted=false;
let salesProfileRead=false;
const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
try {
 const ctx=await browser.newContext({viewport:{width:1440,height:920},serviceWorkers:"block"});
 const identity={username:"synthetic",displayName:"Synthetic Branchline Test Account",role:"BRANCH_ADMIN",legacyRole:"BRANCH MANAGER",branchCode:"STG",branchName:"TEST BRANCH",mustChangePassword:false};
 let denied=false;
 const documentLoads=new Map();
 const gatewayLoads={megaframe:0,flyer:0};
 const gatewayEvents=[];
 const searches=[];
 let releaseSlowSearch;
 const ticket="T".repeat(43), challenge="C".repeat(43);
 const sid="00000000-0000-4000-8000-000000000001";
 // Synthetic credentials exist only in this browser test. No production credentials.
 await ctx.addInitScript(({origin})=>{
   if(location.origin!==origin)return;
   // A remembered PTG account is shared by the same-origin workspace frames.
   // Seed synthetic storage in the shell before opening any application, just
   // as an existing remembered login would be available on first navigation.
   if(location.pathname!=="/branchline/apps/persistent/"&&location.pathname!=="/branchline/apps/")return;
   const encode=x=>btoa(JSON.stringify(x)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
   const now=Math.floor(Date.now()/1000), id="00000000-0000-4000-8000-000000000002";
   const access_token=encode({alg:"HS256",typ:"JWT"})+"."+encode({sub:id,role:"authenticated",exp:now+3600,iat:now})+"."+"A".repeat(43);
   localStorage.setItem("ptg_app_session_id","synthetic-session");
   localStorage.setItem("branchline-ptg-edge-auth",JSON.stringify({access_token,refresh_token:"synthetic-refresh",expires_at:now+3600,expires_in:3600,token_type:"bearer",user:{id,aud:"authenticated",role:"authenticated",email:"test@example.invalid",app_metadata:{},user_metadata:{},created_at:"2026-01-01T00:00:00Z"}}));
 },{origin});
 const cors={"access-control-allow-origin":"*","access-control-allow-headers":"*","access-control-allow-methods":"GET,POST,OPTIONS","content-type":"application/json"};
 const json=(r,body,status=200)=>r.fulfill({status,headers:cors,body:JSON.stringify(body)});
 await ctx.route("**/*",async route=>{
   const req=route.request(),u=new URL(req.url());
   if(u.hostname==="sales-test.supabase.co"){
     if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
     if(u.pathname.startsWith("/auth/v1/")||u.pathname==="/rest/v1/profiles"){
       const incoming=req.headers();
       const response=await fetch(salesApi+u.pathname+u.search,{
         method:req.method(),headers:{apikey:salesAnon,authorization:incoming.authorization||"Bearer "+salesAnon,
           accept:incoming.accept||"application/json","content-type":incoming["content-type"]||"application/json"},
         body:["GET","HEAD"].includes(req.method())?undefined:req.postDataBuffer()
       });
       if(u.pathname==="/auth/v1/token"&&response.ok)salesTokenAccepted=true;
       if(u.pathname==="/rest/v1/profiles"&&response.ok)salesProfileRead=true;
       const headers={...cors};
       if(response.headers.has("content-range"))headers["content-range"]=response.headers.get("content-range");
       return route.fulfill({status:response.status,headers,body:Buffer.from(await response.arrayBuffer())});
     }
     return json(route,[]);
   }
   if(u.hostname.endsWith(".supabase.co")){
     if(req.method()==="OPTIONS")return route.fulfill({status:204,headers:cors});
     let body={};try{body=req.postDataJSON()||{};}catch{}
     if(u.hostname==="example.supabase.co"){
       if(u.pathname.startsWith("/auth/v1/")){
         const user={id:"00000000-0000-4000-8000-000000000002",aud:"authenticated",role:"authenticated",email:"test@example.invalid",app_metadata:{},user_metadata:{},created_at:"2026-01-01T00:00:00Z"};
         if(u.pathname.endsWith("/user"))return json(route,user);
         return json(route,{message:"Synthetic authentication route not provided"},400);
       }
       gatewayEvents.push({endpoint:u.pathname.split("/").at(-1),action:typeof body.action==="string"?body.action:""});
       if(u.pathname.endsWith("/ptg-auth"))return denied?json(route,{ok:false,message:"Synthetic authorization revoked"},401):json(route,{ok:true,account:identity});
       if(u.pathname.endsWith("/ptg-studio-access"))return denied?json(route,{ok:false},403):json(route,{ok:true,ticket});
       if(u.pathname.endsWith("/ptg-logos"))return json(route,{ok:true,logos:{}});
       if(u.pathname.endsWith("/ptg-products")&&body.action==="search"){
         searches.push(body.q);
         if(body.q==="slow-fixture")await new Promise(resolve=>{releaseSlowSearch=resolve;});
         return json(route,{ok:true,products:[],total:0,page:1,campaigns:[]}).catch(()=>{});
       }
       return json(route,{ok:true,products:[],offers:[],branches:[],result:[],rows:[],memos:[],data:[]});
     }
     const studio=u.pathname.endsWith("/megaframe-editor-delivery")?"megaframe":u.pathname.endsWith("/flyer-editor-delivery")?"flyer":null;
     if(studio){
       gatewayEvents.push({endpoint:studio,action:typeof body.action==="string"?body.action:""});
       if(denied)return json(route,{ok:false},403);
       const payload={ok:true,sessionId:sid,challenge,expiresAt:new Date(Date.now()+60*60*1000).toISOString(),workspaceIdentity:{name:identity.displayName,role:identity.legacyRole}};
       if(body.action==="load"){
         assert.equal(body.ticket,ticket);assert.equal(body.publicKey?.kty,"EC");gatewayLoads[studio]++;
         // Actual protected launcher and sandbox; minimal test editor only.
         const html=(studio==="megaframe"?"<!-- PRIVATE MEGAFRAME EDITOR BUNDLE -->":"<!-- PRIVATE EDITOR BUNDLE -->")+'<!doctype html><html><head><title>Isolated test editor</title></head><body><input aria-label="Unsaved studio project"></body></html>';
         Object.assign(payload,{html,sha256:createHash("sha256").update(html).digest("hex"),draftScope:"D".repeat(43),draftKey:"K".repeat(43)});
       }
       return json(route,payload);
     }
     // No unhandled backend call can reach any real service.
     return json(route,{ok:false,message:"Blocked unmocked test service"},403);
   }
   if(u.href==="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"){
     return route.fulfill({status:200,contentType:"application/javascript",
       body:await readFile(path.join(root,".sales-qa-supabase.js"))});
   }
   if(u.origin===origin&&u.pathname==="/branchline/supabase-config.js"){
     return route.fulfill({status:200,contentType:"application/javascript",
       body:"window.BRANCHLINE_SUPABASE_CONFIG="+JSON.stringify({url:"https://sales-test.supabase.co",publishableKey:salesAnon})+";"});
   }
   if(u.origin!==origin)return route.abort();
   const match=roots.find(([prefix])=>u.pathname.startsWith(prefix));
   if(!match)return route.fulfill({status:404,body:"Not found"});
   const [prefix,dir]=match;
   let file=path.resolve(dir,decodeURIComponent(u.pathname.slice(prefix.length)));
   if(file!==dir&&!file.startsWith(dir+path.sep))return route.abort();
   try{
     if((await stat(file)).isDirectory())file=path.join(file,"index.html");
     const bytes=await readFile(file);
     if(req.resourceType()==="document")documentLoads.set(u.pathname,(documentLoads.get(u.pathname)||0)+1);
     return route.fulfill({status:200,contentType:mime[path.extname(file)]||"application/octet-stream",body:bytes});
   }catch{return route.fulfill({status:404,body:"Not found"});}
 });
 const page=await ctx.newPage();
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 // Test-only diagnostics exclude URLs with fragments, headers, request bodies and tokens.
 async function diagnostics(label,action){
   try{return await action();}catch(error){
     const paths=page.frames().map(f=>{try{return new URL(f.url()).pathname;}catch{return "unavailable";}});
     console.error(JSON.stringify({label,paths,gatewayLoads,gatewayEvents,errors:errors.map(x=>x.slice(0,200))}));
     const active=page.frames().find(f=>f.parentFrame()===page.mainFrame()&&f.url().includes(label==="megaframe"?"megaframe":label==="flyer"?"flyer":"megapost"));
     if(active){const status=await active.locator("#status,[role=alert],[role=status]").allTextContents().catch(()=>[]);console.error("Application status:",status.map(x=>x.slice(0,250)));}
     throw error;
   }
 }
 await page.goto(origin+"/branchline/apps/");
 await page.waitForURL(origin+"/branchline/apps/persistent/");
 const header=await page.locator("#workspace-header").elementHandle();
 const select=async id=>{
   await page.locator("#workspace-apps [data-app="+id+"]").click();
   await page.locator("iframe[data-app="+id+"]").waitFor({state:"visible",timeout:45000});
   return page.frameLocator("iframe[data-app="+id+"]");
 };
 const post=await select("megapost");
 await post.getByLabel("Project name").fill("Unfinished MegaPost design",{timeout:45000});
 await post.getByLabel("Exact product barcode").fill("00000528");
 await page.waitForFunction(()=>document.querySelector("#account-role").textContent==="BRANCH MANAGER");
 assert.equal(await post.locator(".mp-header").evaluate(el=>getComputedStyle(el).display),"none");
 console.log("PASS: actual MegaPost editor opened and accepted project inputs.");
 const frame=await select("megaframe");
 const innerFrame=frame.frameLocator("#studio-editor-frame");
 await diagnostics("megaframe",()=>innerFrame.getByLabel("Unsaved studio project").fill("Unfinished frame",{timeout:45000}));
 assert.ok(!(await frame.locator("#studio-editor-frame").getAttribute("sandbox")).includes("allow-same-origin"));
 const flyer=await select("flyer");
 const innerFlyer=flyer.frameLocator("#studio-editor-frame");
 await diagnostics("flyer",()=>innerFlyer.getByLabel("Unsaved studio project").fill("Unfinished flyer",{timeout:45000}));
 assert.ok(!(await flyer.locator("#studio-editor-frame").getAttribute("sandbox")).includes("allow-same-origin"));
 const ptg=await select("ptg");
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Synthetic Branchline Test Account",{},{timeout:45000});
 const searchBox=ptg.getByLabel("Search brand, model, barcode, description");
 await searchBox.waitFor({state:"visible",timeout:45000});
 await searchBox.evaluate(el=>{
   const win=el.ownerDocument.defaultView;
   const original=win.fetch.bind(win);
   win.__searchAborts=[];
   win.fetch=(url,options)=>{
     if(String(url).endsWith("/ptg-products")&&typeof options?.body==="string"){
       const body=JSON.parse(options.body);
       if(body.action==="search"&&body.q==="slow-fixture")options.signal?.addEventListener("abort",()=>win.__searchAborts.push(body.q),{once:true});
     }
     return original(url,options);
   };
 });
 await searchBox.fill("slow-fixture");
 await searchBox.press("Enter");
 for(let attempt=0;!searches.includes("slow-fixture")&&attempt<100;attempt++)await new Promise(r=>setTimeout(r,50));
 assert.ok(searches.includes("slow-fixture"),"Slow search reached the synthetic endpoint");
 try{
   await searchBox.fill("fast-fixture");
   await searchBox.press("Enter");
   await ptg.getByRole("button",{name:"SEARCH",exact:true}).waitFor({state:"visible",timeout:5000});
   assert.ok(searches.includes("fast-fixture"),"Replacement search completed while first response was held");
   assert.deepEqual(await searchBox.evaluate(el=>el.ownerDocument.defaultView.__searchAborts),["slow-fixture"]);
   console.log("PASS: newer PTG search cancels superseded browser request without waiting for its response.");
 }finally{releaseSlowSearch?.();}
 await select("megapost");
 assert.equal(await post.getByLabel("Project name").inputValue(),"Unfinished MegaPost design");
 assert.equal(await post.getByLabel("Exact product barcode").inputValue(),"00000528");
 await select("megaframe");
 assert.equal(await innerFrame.getByLabel("Unsaved studio project").inputValue(),"Unfinished frame");
 await select("flyer");
 assert.equal(await innerFlyer.getByLabel("Unsaved studio project").inputValue(),"Unfinished flyer");
 assert.deepEqual(gatewayLoads,{megaframe:1,flyer:1});
 assert.equal(documentLoads.get("/first-megasaver-ptg/studios/megapost/"),1);
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 // Verify the shell never confers access on its own: server-side denial
 // must be handled by the real protected page, not by an identity cache.
 const eventsBeforeDenial=gatewayEvents.length;
 denied=true;
 await page.locator("#workspace-account > summary").click();
 await page.locator("#workspace-account-tools > summary").click();await page.locator("#workspace-desk").click();
 // A 401 clears the PTG session marker. The shell must then discard every
 // PTG-backed frame, including Data Desk, and return to the welcome view.
 await page.waitForFunction(()=>document.querySelectorAll("#workspace-content iframe").length===0,
   undefined,{timeout:45000});
 await page.locator("#workspace-welcome").waitFor({state:"visible"});
 assert.ok(gatewayEvents.slice(eventsBeforeDenial).some(event=>
   event.endpoint==="ptg-auth"&&event.action==="session"),"The denied request reached PTG authorization");
 assert.equal(await page.locator("#account-name").textContent(),"Branchline Workspace");
 assert.equal(await page.locator("#account-controls").isDisabled(),true);
 assert.equal(await header.evaluate(el=>el===document.querySelector("#workspace-header")),true);
 console.log("PASS: actual MegaPost, PTG and protected Studio launchers in retained shell; synthetic projects retained, opaque sandbox unchanged, server denial not bypassed.");
 await page.goto(origin+"/branchline/apps/?legacy=1");
 await page.locator("nav.cards[aria-label=\"Branchline applications\"]").waitFor({state:"visible"});
 assert.equal(new URL(page.url()).search,"?legacy=1");
 assert.equal(await page.locator("#workspace-header").count(),0);
 console.log("PASS: existing start URL loads persistent shell; explicit legacy fallback remains available.");
 // Exercise the sixth launch route under a fresh, isolated administrator session.
 denied=false;
 identity.role="SYSTEM_ADMIN";
 identity.legacyRole="ADMINISTRATOR";
 await page.goto(origin+"/branchline/apps/persistent/");
 await select("ptg");
 await page.waitForFunction(()=>document.querySelector("#account-name").textContent==="Synthetic Branchline Test Account",{},{timeout:45000});
 await page.locator("#workspace-account > summary").click();
 await page.locator("#workspace-account-tools > summary").click();
 await page.locator("#workspace-desk").click();
 const desk=page.frameLocator("iframe[data-app=desk]");
 await desk.getByRole("heading",{name:"Unified Importer 2.0",exact:true}).waitFor({timeout:45000});
 await desk.getByText("Choose original sources",{exact:true}).waitFor({timeout:45000});
 const sales=await select("sales");
 await sales.getByRole("heading",{name:"Sign in to Branchline",exact:true}).waitFor({timeout:45000});
 await sales.getByLabel("Email, username or mobile number",{exact:true}).fill(salesEmail);
 await sales.getByLabel("Password",{exact:true}).fill(salesPassword);
 await sales.getByRole("button",{name:"Sign in",exact:true}).click();
 await sales.locator("#connected-shell").waitFor({state:"visible",timeout:35000});
 await page.waitForFunction(expected=>document.querySelector("#account-name").textContent===expected,salesName);
 assert.equal(salesTokenAccepted,true,"Sales login reached the real disposable Auth service");
 assert.equal(salesProfileRead,true,"Sales profile was read through disposable PostgREST");

 await select("ptg");
 await page.locator("#workspace-account > summary").click();
 await page.locator("#workspace-account-tools > summary").click();
 await page.locator("#workspace-desk").click();
 await desk.getByRole("heading",{name:"Unified Importer 2.0",exact:true}).waitFor({timeout:45000});
 assert.equal(documentLoads.get("/first-megasaver-ptg/data-desk/"),2,"Only the denied and fresh admin Data Desk loads occurred");
 console.log("PASS: administrator can open the actual Data Desk and original-source intake; Sales Tracker signed in with disposable Supabase Auth and read its role through PostgREST.");

}finally{await browser.close();}
