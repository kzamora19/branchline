// Storage transport. Use only an approved private recovery vault and trusted
// runner. No credential, plaintext archive, or object payload is logged.
import {readFile} from "node:fs/promises";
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
