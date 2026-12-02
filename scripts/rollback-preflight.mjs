// No-deploy rollback preflight. This tool is intentionally incapable of
// changing branches, databases, storage, accounts, or deployment pointers.
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

export const BASELINES=Object.freeze({
 sales:Object.freeze({repository:"kzamora19/branchline",branch:"main",sha:"d922d0e8b8eac817c4b27e814ab21830ab0d90aa",apps:["Workspace","Sales Tracker"]}),
 ptg:Object.freeze({repository:"kzamora19/first-megasaver-ptg",branch:"migration/github-pages",sha:"c8374d1347be45ec077066a097e1895bc3c076bd",apps:["PTG","Data Desk","MegaPost"]}),
 megaframe:Object.freeze({repository:"kzamora19/megaframe-studio",branch:"main",sha:"63e70efdf5a701473b610fe0c7b07cdcde2551bc",apps:["MegaFrame"]}),
 flyer:Object.freeze({repository:"kzamora19/flyer-studio",branch:"main",sha:"0ecc8e9f435995503680ec40d55fa5c6407d33b1",apps:["MegaFlyer"]})
});
const groups=Object.keys(BASELINES);
const sha=x=>typeof x==="string"&&/^[0-9a-f]{40}$/.test(x);
const sequence=x=>Number.isSafeInteger(x)&&x>0;
const evidenceKeys=["verifiedFreshBackups","verifiedPrivateArtifacts","reconciledInFlightWrites","verifiedCompatibleSchema","verifiedProjects","verifiedWriteSafety","verifiedHostedManifest","reviewedRestoreTree"];
const safeId=x=>typeof x==="string"&&/^[A-Za-z0-9._:/-]{1,160}$/.test(x);
function check(ok,message){if(!ok)throw new Error(message);}

// Inputs are attestations from a restricted operations record, not actual
// business data. Presence of an evidence ID is not verification of its truth.
// Even a complete plan is only eligible for human review, never publication.
export function prepareRollbackPlan(input){
 check(input&&typeof input==="object","Missing preflight input");
 const requested=input.scope==="all"?groups:input.scope;
 check(Array.isArray(requested)&&requested.length>0&&requested.every(x=>groups.includes(x))&&new Set(requested).size===requested.length,"Invalid or duplicate module selection");
 check(input.current&&typeof input.current==="object","All current module revisions and manifest sequences are required");
 check(sequence(input.nextSequence),"Invalid next release sequence");
 const blockers=[];
 const modules=groups.map(group=>{
  const base=BASELINES[group],record=input.current[group];
  check(record&&sha(record.head)&&sha(record.observedHead)&&sha(record.baselineSha)&&sequence(record.sequence),"Missing or invalid revision/sequence for "+group);
  check(record.head===record.observedHead,"Production head changed for "+group+"; stop and recheck");
  check(record.baselineSha===base.sha,"Rollback baseline mismatch for "+group);
  check(input.nextSequence>record.sequence,"Rollback sequence must exceed every current module sequence");
  const affected=requested.includes(group);
  if(affected){
   check(["compatible-ui","read-only"].includes(record.mode),"Unsafe raw legacy writer rollback mode for "+group);
   // A read-only rollback is not a substitute for operational write safety.
   if(record.mode==="read-only")blockers.push(group+": read-only fallback; normal writes must stay paused");
   if(record.mode==="compatible-ui"&&!sha(record.compatibilityCommit))blockers.push(group+": missing pinned compatibility build");
  }
  return {group,repository:base.repository,productionBranch:base.branch,apps:base.apps,expectedCurrentHead:record.head,baselineSha:base.sha,currentSequence:record.sequence,selected:affected,
   mode:affected?record.mode:"unchanged",compatibilityCommit:affected&&sha(record.compatibilityCommit)?record.compatibilityCommit:null};
 });
 const e=input.evidence||{};
 for(const key of evidenceKeys)if(!safeId(e[key]))blockers.push("Missing restricted evidence reference: "+key);
 return {status:blockers.length?"HOLD":"REVIEW_ONLY",deploymentAuthorized:false,nextSequence:input.nextSequence,modules,blockers,
  preservation:{database:"keep current live database and additive schema",storage:"keep all current objects and project revisions",browserDrafts:"keep IndexedDB and local storage",receipts:"preserve and reconcile; no blind retries",rollbackStrategy:"new forward commit; never force reset or restore an older database"},
  note:"Evidence identifiers are operator attestations, not independently verified. This plan cannot deploy, publish, restore, or authorize anything."};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  check(process.argv.length===3,"Usage: node scripts/rollback-preflight.mjs <restricted-input.json>");
  const plan=prepareRollbackPlan(JSON.parse(readFileSync(process.argv[2],"utf8")));
  console.log(JSON.stringify(plan,null,2));
  if(plan.status==="HOLD")process.exitCode=2;
 }catch(e){console.error(e.message);process.exitCode=2;}
}
