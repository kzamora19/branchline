/* Isolated integration preview. Never reads, forwards or stores credentials.
 * Only trusted same-origin application documents are styled/observed.
 * Protected editor iframes stay opaque; their original authorization remains in charge. */
(() => {
  "use strict";
  const apps = [
    {id:"ptg",name:"Branchline",icon:"ptg.png",path:"/first-megasaver-ptg/"},
    {id:"sales",name:"Sales Tracker",icon:"sales.png",path:"/branchline/"},
    {id:"megaframe",name:"MegaFrame Studio",icon:"megaframe.png",path:"/first-megasaver-ptg/studios/?studio=megaframe"},
    {id:"flyer",name:"MegaFlyer Studio",icon:"megaflyer.png",path:"/first-megasaver-ptg/studios/?studio=flyer"},
    {id:"megapost",name:"MegaPost Studio",icon:"megapost.svg",path:"/first-megasaver-ptg/studios/megapost/"},
    {id:"desk",name:"Data Desk",icon:"data-desk.png",path:"/first-megasaver-ptg/data-desk/",tool:true},
  ];
  const descriptions=Object.freeze({
    ptg:"Search products, manage prices, and generate price tags.",
    sales:"Monitor sales, performance, targets, and inventory.",
    megaframe:"Create photo frames, collages, and personalized layouts.",
    flyer:"Create promotional flyers and marketing artwork.",
    megapost:"Create promotional social media advertisements.",
    desk:"Access data imports and administrative tools."
  });
  const frames = new Map();
  const observations = new Map();
  const loadStarts = new WeakMap();
  const healthDialog=document.getElementById("workspace-health");
  function observed(id,patch){observations.set(id,{...observations.get(id),...patch,at:new Date().toISOString()});if(healthDialog?.open)renderHealth();}
  const routeChecks=new Map();
  let healthRun=0,storageCheck=0,healthController=null;
  const safeSignals=new Set(["loading","verified","partial","unavailable","restricted","signed_out","maintenance","demo"]);
  const labels={loading:"Loading",verified:"Last request succeeded",partial:"Partial data available",unavailable:"Last request failed",restricted:"Authorization required",signed_out:"Signed out",maintenance:"Maintenance restriction",demo:"Synthetic demo"};
  function serviceSignals(frame){
    const doc=frame&&knownDocument(frame);
    if(!doc)return [];
    const values=[];
    for(const [key,label] of [["auth","Authentication"],["data","Application data"],["inventory","Inventory"],["editor","Protected editor"],["backup","Backups"]]){
      const state=doc.documentElement.getAttribute("data-bl-health-"+key);
      const at=Number(doc.documentElement.getAttribute("data-bl-health-"+key+"-at"));
      if(safeSignals.has(state)&&Number.isFinite(at)&&at>0&&at<=Date.now()+5000){
        const age=Math.max(0,Date.now()-at),stale=age>300000;
        values.push({label,state,age,stale,text:label+": "+labels[state]+(stale?" (over 5 minutes old)":"")});
      }
    }
    return values;
  }
  function healthRows(){
    return apps.map(app=>{
      const f=frames.get(app.id),o=observations.get(app.id),probe=routeChecks.get(app.id),signals=serviceSignals(f);
      const status=!f?(o?"Frame removed":"Not opened"):o?.error?"Frame error observed":f.dataset.ready==="true"?(knownDocument(f)?"Local document observed":"Document inaccessible or route unrecognized"):"Waiting for document";
      const ms=v=>Number.isFinite(v)?Math.round(v)+" ms":"Not measured";
      const route=probe?probe.state+(Number.isFinite(probe.ms)?" · "+ms(probe.ms):""):"Not checked";
      const action=navigator.onLine===false?"Check network connection":(probe?.state==="Unavailable"||probe?.state==="Timed out"||probe?.state?.includes("route not healthy"))?"Check hosting/network; keep current work open":signals.some(s=>s.state==="restricted"||s.state==="signed_out")?"Sign in within the application":signals.some(s=>s.state==="unavailable"||s.state==="partial")?"Review the affected application's message; save work before retrying":signals.some(s=>s.state==="maintenance")?"Contact administrator or check maintenance notice":!signals.length?"Open the application to observe authenticated services":"No automatic action; review timestamps";
      return {app:app.name,status,at:o?.at||null,load:ms(o?.loadMs),switch:ms(o?.switchMs),route,routeAt:probe?.at||null,signals:signals.map(s=>s.text),action};
    });
  }
  function renderHealth(){
    const tbody=document.getElementById("workspace-health-rows");if(!tbody)return;
    tbody.replaceChildren();
    for(const info of healthRows()){
      const row=document.createElement("tr");
      for(const value of [info.app,info.status,info.at?new Date(info.at).toLocaleTimeString():"Not observed",info.load,info.switch,info.route,info.signals.join("; ")||"Not observed",info.action]){
        const td=document.createElement("td");td.style.padding="8px";td.style.borderBottom="1px solid #e2e8f0";td.textContent=value;row.append(td);
      }tbody.append(row);
    }
    document.getElementById("workspace-health-network").textContent=navigator.onLine===false?"Browser reports offline.":"Browser reports a network connection; this does not prove internet access.";
  }
  async function showHealth(){
    if(!healthDialog)return;
    account.open=false;renderHealth();if(!healthDialog.open)healthDialog.showModal();
    const storage=document.getElementById("workspace-health-storage"),check=++storageCheck;
    storage.textContent="Checking local browser storage estimate…";
    try{
      if(!navigator.storage?.estimate)throw Error("unavailable");
      const info=await navigator.storage.estimate();if(check!==storageCheck)return;
      if(!Number.isFinite(info.usage)||!Number.isFinite(info.quota)||info.quota<=0)throw Error("unavailable");
      storage.textContent="Local origin storage: approximately "+(info.usage/1048576).toFixed(1)+" MB used / "+(info.quota/1048576).toFixed(1)+" MB quota. Browser estimate, not database usage.";
    }catch{if(check===storageCheck)storage.textContent="Local storage estimate unavailable.";}
  }
  async function checkPublicRoutes(){
    const token=++healthRun;healthController?.abort();healthController=new AbortController();
    const parent=healthController,button=document.getElementById("workspace-health-probe");
    button.disabled=true;for(const app of apps)routeChecks.set(app.id,{state:"Checking"});renderHealth();
    await Promise.all(apps.map(async app=>{
      const start=performance.now(),controller=new AbortController();
      const stop=()=>controller.abort();parent.signal.addEventListener("abort",stop,{once:true});
      const timer=setTimeout(stop,8000);let state="Unavailable";
      try{
        if(navigator.onLine===false)throw Error("offline");
        const url=new URL(app.path,location.origin);if(url.origin!==location.origin)throw Error("Invalid route");
        const result=await fetch(url.href,{method:"HEAD",credentials:"omit",cache:"no-store",redirect:"error",referrerPolicy:"no-referrer",signal:controller.signal});
        state=result.ok?"HTTP "+result.status+" · route reachable":"HTTP "+result.status+" · route not healthy";
      }catch{state=controller.signal.aborted?"Timed out":"Unavailable";}
      finally{clearTimeout(timer);parent.signal.removeEventListener("abort",stop);}
      if(token===healthRun){routeChecks.set(app.id,{state,ms:performance.now()-start,at:new Date().toISOString()});renderHealth();}
    }));
    if(token===healthRun)button.disabled=false;
  }
  function exportHealth(){
    const payload={format:"branchline-local-health-v1",capturedAt:new Date().toISOString(),online:navigator.onLine,observations:healthRows(),scope:"Local browser and public route observations only. No tokens, user names, URLs, project data or raw error messages."};
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;link.download="branchline-health.json";link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  window.addEventListener("online",()=>{if(healthDialog?.open)renderHealth();});
  window.addEventListener("offline",()=>{if(healthDialog?.open)renderHealth();});

  const artwork="../../icons/r6/Approved.";
  const content=document.getElementById("workspace-content");
  const welcome=document.getElementById("workspace-welcome");
  const accountName=document.getElementById("account-name");
  const accountRole=document.getElementById("account-role");
  const accountStatus=document.getElementById("account-status");
  const notifications=document.getElementById("workspace-notifications");
  const appNotices=document.getElementById("workspace-app-notices");
  const account=document.getElementById("workspace-account");
  const accountTools=document.getElementById("workspace-account-tools");
  const accountControls=document.getElementById("account-controls");
  const changePassword=document.getElementById("workspace-change-password");
  const recover=document.getElementById("workspace-recover");
  const menu=document.getElementById("workspace-menu");
  const pending=document.getElementById("workspace-loading");
  let current=null;
  let observedDocument=null, accountObserver=null;
  let observedNodes=[];
  function watchIdentity(doc){
    const nodes=doc?[...doc.querySelectorAll(".bl-r6-account,.ptg-r6-account,#workspace-account,.mp-account,#connected-user-name,#connected-user-role,#bl-release-check>.bl-update-bell,#connected-shell,#auth-screen")]:[];
    if(doc===observedDocument&&nodes.length===observedNodes.length&&nodes.every((n,i)=>n===observedNodes[i]))return;
    accountObserver?.disconnect();observedDocument=doc;observedNodes=nodes;
    if(!doc)return;
    accountObserver=new MutationObserver(()=>{if(activeDocument()===doc)sync();});
    for(const node of nodes){const shell=node.id==="connected-shell"||node.id==="auth-screen";accountObserver.observe(node,{attributes:true,attributeFilter:["hidden","class","disabled","aria-expanded"],childList:!shell,characterData:!shell,subtree:!shell});}
  }
  function setForeground(frame,doc=knownDocument(frame)){
    if(!doc)return;
    const inactive=frame.dataset.app!==current;
    if(doc.documentElement.classList.contains("bl-workspace-inactive")!==inactive)doc.documentElement.classList.toggle("bl-workspace-inactive",inactive);
  }
  function knownDocument(frame){
    try{
      const url=new URL(frame.contentWindow.location.href);
      if(url.origin!==location.origin || url.username || url.password)return null;
      const path=url.pathname;
      const id=frame.dataset.app;
      const ptg=path.startsWith("/first-megasaver-ptg/") && !path.startsWith("/first-megasaver-ptg/workspace/");
      const allowed=id==="sales"?path==="/branchline/"||path==="/branchline/index.html":
        id==="megaframe"?ptg||path.startsWith("/megaframe-studio/studio/"):
        id==="flyer"?ptg||path.startsWith("/flyer-studio/studio/"):
        ["ptg","megapost","desk"].includes(id)&&ptg;
      if(!allowed)return null;
      return frame.contentDocument;
    }catch{return null;}
  }
  function activeDocument(){return current?knownDocument(frames.get(current)):null;}
  // Scoped only to the outer document; no access to a nested private editor.
  const embeddedCSS = [
    "html.bl-persistent-embedded .bl-app-rail,html.bl-persistent-embedded .bl-startup-host,html.bl-persistent-embedded .ptg-universal-app-rail{display:none!important}",
    "html.bl-persistent-embedded .bl-web-r6{--bl-r6-header:0px!important;padding-top:0!important}",
    "html.bl-persistent-embedded .ptg-web-r6{--ptg-web-header:0px!important;padding-top:0!important}",
    "html.bl-persistent-embedded .bl-web-r6 .connected-topbar,html.bl-persistent-embedded .bl-web-r6 .topbar{top:0!important}",
    "@media(max-width:760px){html.bl-persistent-embedded .bl-web-r6 .connected-topbar #connected-menu,html.bl-persistent-embedded .bl-web-r6 .topbar #mobile-menu{display:inline-flex!important}}",
    "@media(min-width:761px){html.bl-persistent-embedded .bl-web-r6 .connected-topbar #connected-menu,html.bl-persistent-embedded .bl-web-r6 .topbar #mobile-menu{display:none!important}}",
    "html.bl-persistent-embedded body.bl-protected-shell>header,html.bl-persistent-embedded .mp-header{display:none!important}",
    "html.bl-persistent-embedded .bl-mobile-brand,html.bl-persistent-embedded .ptg-official-mobile-logo{display:none!important}",
    "html.bl-persistent-embedded .bl-protected-app-open .bl-protected-app-overlay{display:none!important}",
    "html.bl-persistent-embedded .mp-shell{grid-template-rows:minmax(0,1fr)!important;--mp-header-height:0px!important}",
    "html.bl-persistent-embedded #bl-release-check>.bl-update-bell{display:none!important}",
    "html.bl-persistent-embedded #bl-update-dropdown{position:fixed!important;top:8px!important;right:8px!important;left:auto!important}"
  ].join("\n");
  const attached=new WeakSet();
  function attach(frame){
    const doc=knownDocument(frame);
    if(!doc)return;
    if(!doc.getElementById("branchline-persistent-preview-css")){
      const style=doc.createElement("style");
      style.id="branchline-persistent-preview-css";style.textContent=embeddedCSS;doc.head.append(style);
    }
    doc.documentElement.classList.add("bl-persistent-embedded","bl-parent-bell","bl-mobile-embedded");
    setForeground(frame,doc);
    if(attached.has(doc))return;
    attached.add(doc);
    // Only existing application switch links, never customer/project links or auth actions.
    doc.addEventListener("click",event=>{
      if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
      const link=event.target.closest?.(".bl-rail-link,.bl-drawer-link,.ptg-official-app-choice,.bl-protected-app-link,.bl-protected-app-list-link,.ptg-universal-drawer-link,.ptg-r6-branchline-wordart,.bl-startup-header a,.mp-header-apps a,.bl-r6-branchline-wordart,.mp-brand-home,.mp-wordmark");
      if(!link||!link.href)return;
      const target=new URL(link.href,location.origin);
      if(target.origin!==location.origin||target.hash||target.username||target.password)return;
      if(target.pathname==="/branchline/apps/"){event.preventDefault();open(null);return;}
      const found=apps.find(a=>{const u=new URL(a.path,location.origin);return u.pathname===target.pathname&&u.search===target.search;});
      const ptgShortcut=target.pathname==="/first-megasaver-ptg/products/"&&target.search==="";
      if(found||ptgShortcut){event.preventDefault();event.stopImmediatePropagation();open(found?.id||"ptg");}
    },true);
  }
  function setText(node,text){if(node.textContent!==text)node.textContent=text;}
  function accountAction(doc){
    const sales=doc.querySelector("#connected-shell:not([hidden]) #sign-out");
    if(sales)return {label:sales.textContent.trim()||"Sign out of Sales Tracker",button:sales};
    const ptg=[...doc.querySelectorAll(".ptg-r6-account button.secondary-button,.mp-account button.secondary-button")].find(button=>!button.closest("[hidden]"));
    if(ptg)return {label:ptg.textContent.trim()||"Sign out of Branchline",button:ptg};
    if(doc.querySelector("#workspace-account:not([hidden]) summary"))return {label:"Manage Branchline account",gateway:true};
    return null;
  }
  function passwordAction(doc){
    const button=doc?.querySelector("#connected-shell:not([hidden]) #change-password");
    return button&&!button.hidden&&!button.disabled?button:null;
  }
  function menuAction(doc){return doc?.querySelector(".mp-sidebar button[aria-label=\"Toggle sidebar\"],.bl-web-r6 .bl-rail-brand,.ptg-web-r6 .ptg-official-brand-logo,.bl-protected-brand,#connected-menu,#mobile-menu");}
  function parentBell(){return document.querySelector("#bl-release-check>.bl-update-bell");}
  function syncNotifications(appBell){
    const floating=window.BranchlineReleaseUpdates?.isFloating?.();
    const bell=appBell||parentBell();
    notifications.hidden=!!floating;
    appNotices.hidden=!floating||!appBell;
    setText(appNotices,appBell?.classList.contains("has-notices")||appBell?.classList.contains("has-update")?
      "Application notifications • New":"Application notifications");
    notifications.classList.toggle("has-notices",!!bell&&(bell.classList.contains("has-notices")||bell.classList.contains("has-update")));
    notifications.disabled=!bell;
  }
  function sync(){
    const doc=activeDocument();
    watchIdentity(doc);
    if(!doc){setText(accountName,current?"Account":"Branchline Workspace");setText(accountRole,current?"Sign in within the application":"Select an application");syncNotifications(null);accountControls.disabled=true;changePassword.hidden=true;recover.hidden=true;menu.disabled=!current;return;}
    const selectors=[".bl-r6-account summary",".ptg-r6-account summary","#workspace-account:not([hidden]) summary",".mp-account summary"];
    let identity=selectors.map(s=>doc.querySelector(s)).find(el=>el&&!el.closest("[hidden]")&&el.querySelector("strong")?.textContent.trim());
    let name=identity?.querySelector("strong")?.textContent.trim()||"";
    let role=identity?.querySelector("small")?.textContent.trim()||"";
    if(!name&&doc.querySelector("#connected-shell:not([hidden])")){
      name=doc.getElementById("connected-user-name")?.textContent.trim()||"";
      role=doc.getElementById("connected-user-role")?.textContent.trim()||"";
    }
    // Login pages must not reuse the previous application's account identity.
    setText(accountName,name||"Account");
    setText(accountRole,role||"Sign in within the application");
    // Recovery is offered only when a known app has no verified identity.
    // Never silently reload an existing authorized editor or copy a session.
    recover.hidden=!!name||!["megaframe","flyer","megapost","desk"].includes(current);
    syncNotifications(doc.querySelector("#bl-release-check>.bl-update-bell"));
    const action=accountAction(doc);accountControls.disabled=!action||!!action.button?.disabled;
    setText(accountControls,action?.label||"No signed-in account");
    changePassword.hidden=!passwordAction(doc);
    const toggle=menuAction(doc);menu.disabled=!toggle;
    if(toggle?.hasAttribute("aria-expanded"))menu.setAttribute("aria-expanded",toggle.getAttribute("aria-expanded"));else menu.removeAttribute("aria-expanded");
  }
  // Do not retain protected app documents after a PTG session is revoked.
  // This event observes only the session marker change, not its content.
  window.addEventListener("storage",event=>{
    if(event.key!=="ptg_app_session_id"||!event.oldValue||event.oldValue===event.newValue)return;
    const active=current;
    for(const [id,frame] of frames){
      if(id==="sales")continue;
      frame.remove();frames.delete(id);
    }
    if(active&&active!=="sales")open(null);
    else sync();
  });
  account.addEventListener("toggle",()=>{if(!account.open)accountTools.open=false;});
  function open(id){
    if(id!==null&&!apps.some(a=>a.id===id))return;
    if(id===current&&id!==null){account.open=false;sync();return;}
    account.open=false;setText(accountStatus,"");
    window.BranchlineReleaseUpdates?.close?.();
    current=id;
    const switchStarted=performance.now();
    if(id&&!frames.has(id)){
      const app=apps.find(a=>a.id===id);
      const frame=document.createElement("iframe");
      frame.title=app.name;frame.dataset.app=id;
      frame.referrerPolicy="no-referrer";
      frame.allow="clipboard-write; web-share";
      frame.src=new URL(app.path,location.origin).href;
      loadStarts.set(frame,performance.now());
      frame.addEventListener("load",()=>{attach(frame);frame.dataset.ready="true";const start=loadStarts.get(frame),duration=Number.isFinite(start)?performance.now()-start:undefined;loadStarts.delete(frame);observed(id,{error:false,loadMs:duration,switchMs:current===id?duration:undefined});if(current===id){frame.hidden=false;pending.hidden=true;sync();}});
      frame.addEventListener("error",()=>{loadStarts.delete(frame);observed(id,{error:true,loadMs:undefined,switchMs:undefined});});
      observed(id,{error:false,loadMs:undefined,switchMs:undefined});
      frames.set(id,frame);content.append(frame);
    }
    for(const [key,frame] of frames){frame.hidden=key!==id||frame.dataset.ready!=="true";setForeground(frame);if(key!==id){const doc=knownDocument(frame);const bell=doc?.querySelector("#bl-release-check>.bl-update-bell");if(bell?.getAttribute("aria-expanded")==="true")bell.click();}}
    welcome.hidden=id!==null;
    if(id===null)renderRecent();
    pending.hidden=!id||frames.get(id)?.dataset.ready==="true";
    document.querySelectorAll("#workspace-apps [data-app]").forEach(b=>{if(b.dataset.app===id)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");});
    if(id)attach(frames.get(id));
    sync();
    if(id&&frames.get(id)?.dataset.ready==="true")observed(id,{switchMs:performance.now()-switchStarted});
  }
  function choice(app,compact){
    const button=document.createElement("button");button.type="button";button.dataset.app=app.id;button.title=app.name;button.setAttribute("aria-label","Open "+app.name);
    const img=document.createElement("img");img.src=artwork+app.icon+(app.id==="megapost"?"?v=2026120115":"");img.alt="";if(compact){const tile=document.createElement("span");tile.className="workspace-icon-tile";tile.append(img);button.append(tile);}else button.append(img);
    if(!compact){
      button.className="dashboard-card";
      const copy=document.createElement("span");copy.className="dashboard-card-copy";
      const label=document.createElement("strong");label.textContent=app.name;
      const description=document.createElement("small");description.textContent=descriptions[app.id];
      copy.append(label,description);
      const action=document.createElement("span");action.className="dashboard-open";action.textContent="Open application →";
      button.append(copy,action);
    }
    button.addEventListener("click",()=>open(app.id));return button;
  }
  function renderRecent(){
    const list=document.getElementById("workspace-recent");
    list.replaceChildren();
    for(const id of frames.keys()){
      const app=apps.find(a=>a.id===id);
      const button=document.createElement("button");button.type="button";button.dataset.app=id;button.textContent=app.name;
      button.addEventListener("click",()=>open(id));list.append(button);
    }
    document.getElementById("workspace-recent-empty").hidden=frames.size>0;
  }
  document.getElementById("workspace-release").textContent=document.querySelector("[data-branchline-web-release]").dataset.releaseLabel;
  document.getElementById("workspace-installation").textContent=window.chrome?.webview||window.matchMedia("(display-mode: standalone)").matches||navigator.standalone?"Branchline Workspace is installed on this device.":"Running in browser mode.";
  for(const app of apps){if(!app.tool)document.getElementById("workspace-apps").append(choice(app,true));document.getElementById("workspace-choices").append(choice(app,false));}
  document.getElementById("workspace-desk").addEventListener("click",()=>open("desk"));
  for(const id of ["workspace-health-open","workspace-health-menu","workspace-health-refresh"])document.getElementById(id)?.addEventListener("click",()=>void showHealth());
  document.getElementById("workspace-health-close")?.addEventListener("click",()=>healthDialog.close());
  document.getElementById("workspace-health-probe")?.addEventListener("click",()=>void checkPublicRoutes());
  document.getElementById("workspace-health-export")?.addEventListener("click",exportHealth);
  recover.addEventListener("click",()=>{
    if(recover.hidden||!current)return;
    const app=apps.find(a=>a.id===current),frame=frames.get(current);
    if(!app||!frame||!knownDocument(frame))return;
    if(!window.confirm("Reopen the selected application for authorization? Unsaved work in that application may be lost."))return;
    frame.dataset.ready="false";frame.hidden=true;pending.hidden=false;account.open=false;
    loadStarts.set(frame,performance.now());observed(current,{error:false,loadMs:undefined,switchMs:undefined});
    frame.src=new URL(app.path,location.origin).href;
  });
  document.getElementById("workspace-home").addEventListener("click",()=>open(null));
  menu.addEventListener("click",()=>{const button=menuAction(activeDocument());if(button)button.click();sync();});
  accountControls.addEventListener("click",()=>{
    const doc=activeDocument(),action=doc&&accountAction(doc);
    if(!action)return;
    account.open=false;
    if(action.gateway){open("ptg");return;}
    // Delegate sign-out/exit to the existing application handler. No tokens or
    // credentials are accessed and no account state is synthesized in the shell.
    action.button?.click();sync();
  });
  changePassword.addEventListener("click",()=>{
    const button=passwordAction(activeDocument());
    account.open=false;
    // Opens the application's own password dialog; the shell never handles credentials.
    button?.click();sync();
  });
  function showNotifications(event){
    event.stopPropagation();
    account.open=false;
    const doc=activeDocument(),bell=doc?.querySelector("#bl-release-check>.bl-update-bell");
    if(bell){window.BranchlineReleaseUpdates?.close?.();doc.documentElement.classList.add("bl-parent-bell");bell.click();}
    else parentBell()?.click();
    sync();
  }
  notifications.addEventListener("click",showNotifications);
  appNotices.addEventListener("click",showNotifications);
  // Targeted mutation observers update account and badge promptly. A low-rate
  // fallback detects newly mounted React account elements and widget changes.
  window.setInterval(()=>{if(document.visibilityState==="visible")sync();},2000);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")sync();});
  const requested=new URLSearchParams(location.search).get("app");
  open(apps.some(app=>app.id===requested)?requested:null);
})();
