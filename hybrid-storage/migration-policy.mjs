// Dry-run classification and copy evidence policy. Never modifies data or deletes a source.
export function classifyStorageBucket(bucket) {
  const known = {
    "ptg-branding": "copy-candidate",
    "flyer-product-photos": "copy-candidate",
    "flyer-shared-assets": "copy-candidate",
    "flyer-studio-private": "copy-candidate",
    "megaframe-editor-release": "retain-protected-release",
    "flyer-editor-release": "retain-protected-release",
    "branchline-recovery": "exclude-backup-vault"
  };
  return Object.hasOwn(known,bucket) ? known[bucket] : "manual-review";
}
export function verifyMigrationCopy({source, destination, allowedParent, backupParentIds, currentSourceRevision}={}) {
  // This only evaluates evidence supplied by a trusted copy worker. It makes no
  // network calls, no permissions decisions, and no deletion or updates.
  const bad = code => ({verified:false,code});
  const sha = x => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  const id = x => typeof x === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(x);
  if(!source || !destination || !id(allowedParent) ||
     !Array.isArray(backupParentIds) || backupParentIds.length===0 ||
     backupParentIds.some(x=>!id(x)) || backupParentIds.includes(allowedParent)) return bad("INVALID_OPERATIONAL_ROOT");
  if(classifyStorageBucket(source.bucket)!=="copy-candidate") return bad("SOURCE_NOT_ELIGIBLE");
  if(typeof source.key!=="string" || !source.key || typeof source.revision!=="string" ||
      !source.revision || currentSourceRevision!==source.revision) return bad("SOURCE_CHANGED");
  if(!sha(source.sha256)||!sha(destination.sha256)||source.sha256!==destination.sha256 ||
     !Number.isSafeInteger(source.sizeBytes)||source.sizeBytes<0||source.sizeBytes!==destination.sizeBytes)
    return bad("INTEGRITY_MISMATCH");
  if(!id(destination.fileId)||destination.parentId!==allowedParent||
     destination.trashed!==false || destination.privateVerified!==true)
    return bad("DESTINATION_UNVERIFIED");
  if(destination.independentReadback!==true) return bad("READBACK_REQUIRED");
  return {verified:true,code:"COPY_VERIFIED_KEEP_SOURCE"};
}
