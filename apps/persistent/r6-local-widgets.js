/* Local R6 widget integration. Production updater/bootstrap are unchanged. */
(function(root){
"use strict";
const doc=root.document,script=doc.currentScript;
const allowed=()=>{
 return root.top===root&&root.location.protocol==="http:"&&["localhost","127.0.0.1"].includes(root.location.hostname)&&/^\/branchline\/apps\/persistent(?:\/index\.html)?\/?$/.test(root.location.pathname)&&doc.documentElement.hasAttribute("data-r6-local-lab")&&script?.hasAttribute("data-r6-local-widgets");
};
if(!allowed())return;
const questions=Object.freeze([
 ["target-pace","Why are we behind our monthly target?"],
 ["projection","Are we likely to achieve our target?"],
 ["ps-coaching","Which PS needs coaching?"],
 ["replenishment","What stocks should we replenish?"],
 ["promotion-products","Which products should we promote?"],
 ["expiring-promotions","Which promotions are expiring?"],
 ["barangays","Which barangays generate the highest sales?"],
 ["transfers","Which products should be transferred to other branches?"],
 ["data-quality","Which records require correction?"]
]);
const assets=Object.freeze({assistant:"/branchline/widgets/assets/assistant.webp",announcements:"/branchline/widgets/assets/announcements.svg",guide:"/branchline/widgets/assets/guide.svg"});
function context(){
 const id=doc.querySelector("#workspace-content iframe:not([hidden])")?.dataset.app;
 return ({sales:"sales-tracker",ptg:"price-tag-generator",megaframe:"megaframe-studio",flyer:"flyer-studio",megapost:"megapost-studio",desk:"data-desk"})[id]||"workspace";
}
function start(){
 if(!allowed()||doc.getElementById("bl-floating-widgets")||!root.BranchlineFloatingWidgets||!root.BranchlineHelpPanel||!root.BranchlineGuideContent)return;
 let controller,help,activeRequest=0;
 const notice=doc.createElement("dialog");notice.setAttribute("aria-label","R6 announcements and updates");
 notice.style.cssText="max-width:min(420px,90vw);border:1px solid #94a3b8;border-radius:12px;padding:20px;background:white;color:#152b46";
 const heading=doc.createElement("h2"),body=doc.createElement("p"),close=doc.createElement("button");
 heading.textContent="R6 announcements and updates";body.textContent="Local test environment. Production release checks and live announcements are disabled. No update availability is inferred.";
 close.type="button";close.textContent="Close";close.addEventListener("click",()=>notice.close());notice.append(heading,body,close);doc.body.append(notice);
 function request(key){
  const id=++activeRequest;
  return new Promise(resolve=>{
   let done=false;
   const finish=message=>{
    if(done)return;done=true;root.clearTimeout(timer);
    resolve(message);
    if(id===activeRequest&&message==="Opened the evidence-based answer inside Sales Tracker.")controller?.close();
   };
   const timer=root.setTimeout(()=>finish("Management analysis not available yet. Open Sales Tracker Overview and try again."),6000);
   doc.dispatchEvent(new CustomEvent("branchline-r6-management-navigation",{detail:{key,respond:finish,isActive:()=>id===activeRequest&&!done}}));
  });
 }
 try{
  help=root.BranchlineHelpPanel.create({document:doc,host:doc.body,content:root.BranchlineGuideContent,onDismiss:()=>controller?.close(),
   managementActions:()=>questions.map(([key,label])=>({label,run:()=>request(key)}))});
  controller=root.BranchlineFloatingWidgets.mount({document:doc,host:doc.body,assets,getContext:context,
   onOpen:(key,button)=>{if(key==="announcements"){controller.close();notice.showModal();return;}help.open(key,context(),button);},
   onClose:()=>{activeRequest++;help.close(false);}});
 }catch(error){help?.dispose();notice.remove();console.warn("Local R6 widgets could not start.",error);}
}
if(doc.readyState==="loading")doc.addEventListener("DOMContentLoaded",start,{once:true});else start();
})(window);
