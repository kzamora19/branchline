// Storage transport. Use only an approved private recovery vault and trusted
// runner. No credential, plaintext archive, or object payload is logged.
import {readFile,writeFile,mkdir,rm} from "node:fs/promises";
import {join} from "node:path";
import {hash,validateManifest} from "./backup-vault-crypto.mjs";
const VAULT="https://ebzyhdmramgrinmoimna.supabase.co";
const BUCKET="branchline-recovery";
const check=(ok,message)=>{if(!ok)throw Error(message);};
function client(serviceKey,request=fetch){
 check(typeof serviceKey==="string"&&serviceKey.length>30,"Missing vault storage credential");
 // New secret API keys are sent as apikey only; legacy service role JWTs
 // also supply Authorization. Never accept a public/anonymous credential.
 const headers={apikey:serviceKey};
 if(serviceKey.startsWith("sb_secret_")){}
 else{
  const parts=serviceKey.split(".");
  check(parts.length===3,"Invalid vault service credential");
  let payload;
  try{payload=JSON.parse(Buffer.from(parts[1],"base64url").toString("utf8"));}catch{throw Error("Invalid vault credential");}
  check(payload.role==="service_role"&&payload.ref==="ebzyhdmramgrinmoimna","Vault service credential is not scoped to the backup project");
  headers.authorization="Bearer "+serviceKey;
 }
 return async(path,init={})=>{
  let result;
  try{result=await request(VAULT+"/storage/v1/"+path,{...init,headers:{...headers,...init.headers},redirect:"error",signal:AbortSignal.timeout(120000)});}
  catch{throw Error("Vault transport failed");}
  check(result.ok,"Vault rejected request (HTTP "+result.status+")");
  return result;
 };
}
// Write each new object exactly once, verify by reading its bytes, and
// publish the manifest LAST. Failed sets never receive a verified manifest.
// A unique ID prevents an accidental overwrite of a previous backup.
export async function uploadVerifiedSet({directory,serviceKey,expectedManifestSha256,maxAdditionalBytes,request=fetch}){
 const bytes=await readFile(join(directory,"manifest.bin"));
 check(hash(bytes)===expectedManifestSha256,"Untrusted local manifest");
 const m=validateManifest(JSON.parse(bytes));
 check(Number.isSafeInteger(maxAdditionalBytes)&&maxAdditionalBytes>0&&m.ciphertextBytes+bytes.length<=maxAdditionalBytes,"Backup capacity limit exceeded");
 const api=client(serviceKey,request);
 const prefix=m.source+"/"+m.id+"/";
 async function putAndCheck(name,data,sha){
  const path=BUCKET+"/"+prefix+name;
  await api("object/"+path,{method:"POST",headers:{"content-type":"application/octet-stream","x-upsert":"false"},body:data});
  const r=await api("object/authenticated/"+path);
  const remote=Buffer.from(await r.arrayBuffer());
  check(remote.length===data.length&&hash(remote)===sha,"Uploaded backup checksum mismatch");
 }
 for(const c of m.chunks){
  const data=await readFile(join(directory,c.name));
  check(data.length===c.bytes&&hash(data)===c.sha256,"Local ciphertext checksum mismatch");
  await putAndCheck(c.name,data,c.sha256);
 }
 await putAndCheck("manifest.bin",bytes,expectedManifestSha256);
 return {source:m.source,id:m.id,manifestObject:prefix+"manifest.bin",manifestSha256:expectedManifestSha256,ciphertextBytes:m.ciphertextBytes,chunkCount:m.chunks.length,verification:"checksum_verified"};
}

// Retention only: remove one registered set. The manifest goes first so a
// partly deleted set can never look complete; every name is pinned to the set.
export async function deleteRecoverySet({source,id,names,serviceKey,request=fetch}){
 check(["sales","ptg","megaframe","flyer"].includes(source)&&/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$/.test(id),"Invalid recovery identity");
 check(Array.isArray(names)&&names.includes("manifest.bin")&&names.every(n=>n==="manifest.bin"||/^[0-9]{6}\.bin$/.test(n)),"Unexpected recovery object name");
 const api=client(serviceKey,request);
 const prefix=source+"/"+id+"/";
 const chunks=names.filter(n=>n!=="manifest.bin").sort();
 const batches=[["manifest.bin"]];
 for(let i=0;i<chunks.length;i+=100)batches.push(chunks.slice(i,i+100));
 for(const batch of batches){
  await api("object/"+BUCKET,{method:"DELETE",headers:{"content-type":"application/json"},body:JSON.stringify({prefixes:batch.map(n=>prefix+n)})});
 }
 return {source,id,deletedObjects:chunks.length+1};
}

// Recover ciphertext only, using an independently retained manifest checksum.
// The caller must use a new directory on a restricted volume.
export async function downloadVerifiedSet({source,id,destination,serviceKey,expectedManifestSha256,request=fetch}){
 check(["sales","ptg","megaframe","flyer"].includes(source)&&/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$/.test(id),"Invalid recovery identity");
 check(/^[a-f0-9]{64}$/.test(expectedManifestSha256),"Trusted manifest checksum required");
 const api=client(serviceKey,request);
 const prefix="object/authenticated/"+BUCKET+"/"+source+"/"+id+"/";
 const fetchBytes=async(name,maximum)=>{
  const response=await api(prefix+name);
  const size=response.headers.get("content-length");
  if(size!==null)check(Number.isSafeInteger(Number(size))&&Number(size)<=maximum,"Recovery object exceeds expected size");
  const reader=response.body?.getReader();
  check(reader,"Missing recovery body");
  const buffers=[];let bytes=0;
  try{
   while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;check(bytes<=maximum,"Recovery object exceeds expected size");buffers.push(Buffer.from(value));}
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  return Buffer.concat(buffers,bytes);
 };
 const manifestBytes=await fetchBytes("manifest.bin",1024*1024);
 check(hash(manifestBytes)===expectedManifestSha256,"Vault manifest checksum mismatch");
 const manifest=validateManifest(JSON.parse(manifestBytes));
 check(manifest.source===source&&manifest.id===id,"Recovery identity mismatch");
 check(manifest.ciphertextBytes<=700000000,"Recovery exceeds configured vault size");
 await mkdir(destination,{mode:0o700}); // no recursive or existing directory
 try{
  for(const c of manifest.chunks){
   const data=await fetchBytes(c.name,c.bytes);
   check(data.length===c.bytes&&hash(data)===c.sha256,"Vault recovery chunk checksum mismatch");
   await writeFile(join(destination,c.name),data,{mode:0o600,flag:"wx"});
  }
  await writeFile(join(destination,"manifest.bin"),manifestBytes,{mode:0o600,flag:"wx"});
 }catch(e){await rm(destination,{recursive:true,force:true});throw e;}
 return {directory:destination,manifestSha256:expectedManifestSha256,source,id,verification:"checksum_verified"};
}
