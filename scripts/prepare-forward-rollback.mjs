// Prepare a new forward rollback commit in a local Git repository only.
// No push, checkout, reset, reference mutation, database, or storage commands.
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {prepareRollbackPlan} from "./rollback-preflight.mjs";
const manifests={sales:"updates/release.json",ptg:"public/updates/release.json",megaframe:"studio/updates/release.json",flyer:"site/studio/updates/release.json"};
// Conservative file-level fences: do not discard newer write/recovery clients.
// A finer-grained rollback of these files needs a separately reviewed release.
const protectedPaths={
 sales:["supabase","auth-app.js","unified-import.mjs","unified-import-ui.mjs"],
 ptg:["supabase","app/data-desk","app/studios/megapost/page.tsx","lib/ptg","lib/supabase"],
 megaframe:["supabase","studio/draft-vault.js","studio/launch.js","private-release"],
 flyer:["supabase","site/studio/draft-vault.js","site/studio/launch.js"]
};
const sha=x=>typeof x==="string"&&/^[0-9a-f]{40}$/.test(x);
function requireCondition(ok,message){if(!ok)throw Error(message);}
const git=(directory,...args)=>execFileSync("git",["-C",directory,...args],{encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
function commit(directory,oid){
 requireCondition(sha(oid),"Invalid pinned object");
 requireCondition(git(directory,"rev-parse","--verify",oid+"^{commit}")===oid,"Pinned commit not available");
 return oid;
}
function manifest(directory,oid,group){
 const data=JSON.parse(git(directory,"show",oid+":"+manifests[group]));
 requireCondition(data.schema===1&&data.channel==="production"&&data.app===group&&Number.isSafeInteger(data.sequence),"Invalid release manifest in "+group);
 return data;
}
// Caller must explicitly supply independently reviewed compatibility commits.
// A raw legacy baseline is never a compatibility build. The current backend is
// preserved. All validation runs before a Git object is created.
export function prepareForwardObjects(input,repositories){
 const plan=prepareRollbackPlan(input);
 requireCondition(plan.status==="REVIEW_ONLY","Rollback preflight HOLD: "+plan.blockers.join("; "));
 const checked=plan.modules.map(m=>{
  const directory=repositories?.[m.group];
  requireCondition(typeof directory==="string"&&directory.length>0,"Missing local repository "+m.group);
  const live=git(directory,"rev-parse","--verify","refs/remotes/origin/"+m.productionBranch);
  requireCondition(live===m.expectedCurrentHead,"Observed local remote ref is stale or changed for "+m.group);
  const liveCommit=commit(directory,live);
  commit(directory,m.baselineSha);
  requireCondition(manifest(directory,liveCommit,m.group).sequence===m.currentSequence,"Live source manifest mismatch for "+m.group);
  if(!m.selected)return {...m,directory};
  const compat=commit(directory,m.compatibilityCommit);
  requireCondition(compat!==m.baselineSha,"Raw baseline cannot be published as rollback");
  requireCondition(manifest(directory,compat,m.group).sequence===plan.nextSequence,"Compatibility build must already carry exact new release sequence");
  const tree=git(directory,"rev-parse",compat+"^{tree}");
  // Retain all candidate database migration and function sources from the live
  // tree. These paths are not intended to be touched by an interface rollback.
  const diff=git(directory,"diff","--name-only",liveCommit,compat,"--",...protectedPaths[m.group]);
  requireCondition(!diff,"Rollback would change protected write/recovery source in "+m.group);
  return {...m,directory,compat,tree};
 });
 // Recheck remote-tracking refs before preparation; real remote fetch is a
 // separate required operator step. Nothing below updates any refs.
 for(const m of checked)requireCondition(git(m.directory,"rev-parse","--verify","refs/remotes/origin/"+m.productionBranch)===m.expectedCurrentHead,"Local remote ref changed during preflight");
 const prepared=checked.filter(m=>m.selected).map(m=>{
  const oid=git(m.directory,"-c","user.name=Branchline rollback preparation","-c","user.email=rollback@branchline.invalid","commit-tree",m.tree,"-p",m.expectedCurrentHead,"-m","Prepare compatible rollback release "+plan.nextSequence+" ("+m.group+"); no deployment");
  requireCondition(sha(oid)&&git(m.directory,"rev-parse",oid+"^")===m.expectedCurrentHead&&git(m.directory,"rev-parse",oid+"^{tree}")===m.tree,"Forward commit verification failed");
  return {group:m.group,repository:m.repository,commit:oid,parent:m.expectedCurrentHead,tree:m.tree,compatibilityCommit:m.compat,sequence:plan.nextSequence};
 });
 return {status:"PREPARED_REVIEW_ONLY",deploymentAuthorized:false,prepared,notes:["No refs updated or pushed. Commit objects remain local and should be pinned by the authorized release operator after review.","Refresh actual remote heads and hosted manifests immediately before any separately authorized publish.","Evidence IDs are operator attestations; this tool does not verify backups or protected write paths independently."]};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  requireCondition(process.argv.length===4,"Usage: node scripts/prepare-forward-rollback.mjs <restricted-plan.json> <local-repositories.json>");
  console.log(JSON.stringify(prepareForwardObjects(JSON.parse(readFileSync(process.argv[2],"utf8")),JSON.parse(readFileSync(process.argv[3],"utf8"))),null,2));
 }catch(e){console.error(e.message);process.exitCode=2;}
}
