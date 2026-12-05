// Offline-only: decrypt and verify a full recovery set without connecting to
// Supabase or modifying a database.
import {createHash,createPrivateKey,createPublicKey} from "node:crypto";
import {execFileSync} from "node:child_process";
import {createReadStream} from "node:fs";
import {lstat,mkdir,readFile,readdir,rm,stat,writeFile} from "node:fs/promises";
import {dirname,join,relative,resolve,sep,isAbsolute} from "node:path";
import {pathToFileURL} from "node:url";
import {decryptArchive,hash,validateManifest} from "./backup-vault-crypto.mjs";
import {SOURCES} from "./backup-vault-run.mjs";

const assert=(ok,message)=>{if(!ok)throw Error(message);};
const SHA256=/^[a-f0-9]{64}$/;

async function hashFile(file){
 const digest=createHash("sha256");
 for await(const chunk of createReadStream(file))digest.update(chunk);
 return digest.digest("hex");
}

function safeArchivePath(value){
 assert(typeof value==="string"&&value.length<=4096&&!value.includes("\0")&&!value.includes("\\"),"Unsafe archive path");
 let path=value;
 while(path.startsWith("./"))path=path.slice(2);
 path=path.replace(/\/+$/,"");
 if(path===""||path===".")return "";
 assert(!path.startsWith("/")&&!/^[a-zA-Z]:/.test(path),"Unsafe archive path");
 const parts=path.split("/");
 assert(parts.every(part=>part&&part!=="."&&part!==".."),"Unsafe archive path");
 return parts.join("/");
}

export function parseTrustedFullChecksum(text,source){
 assert(Object.hasOwn(SOURCES,source),"Invalid recovery source");
 assert(typeof text==="string","Invalid checksum handoff file");
 let handoff;
 try{handoff=JSON.parse(text.replace(/^\uFEFF/,""));}catch{throw Error("Invalid checksum handoff file");}
 assert(handoff?.format==="branchline-backup-vault-manifest-checksums-v1"&&Array.isArray(handoff.records),"Invalid checksum handoff file");
 const records=handoff.records.filter(record=>record?.source===source&&record?.captureKind==="full");
 assert(records.length===1&&SHA256.test(records[0].manifestSha256),"A single trusted full-set checksum is required");
 return records[0].manifestSha256;
}

export function validateArchiveListing(listing,details){
 const names=listing.split(/\r?\n/).filter(Boolean);
 const modes=details.split(/\r?\n/).filter(Boolean);
 assert(names.length>0&&names.length===modes.length&&names.length<=100000,"Invalid or oversized archive listing");
 const files=new Set(),directories=new Set();
 for(let i=0;i<names.length;i++){
  const path=safeArchivePath(names[i]);
  const mode=modes[i][0];
  assert(mode==="-"||mode==="d","Archive contains a link or unsupported file type");
  const set=mode==="d"?directories:files;
  assert(!files.has(path)&&!directories.has(path),"Archive contains a duplicate path");
  set.add(path);
 }
 return {files,directories};
}

export async function findEncryptedSetDirectory(input,source,expectedManifestSha256){
 const base=resolve(input),manifestAtBase=join(base,"manifest.bin");
 try{
  const info=await lstat(manifestAtBase);
  assert(info.isFile()&&!info.isSymbolicLink(),"Invalid encrypted manifest path");
  return base;
 }catch(error){if(error.code!=="ENOENT")throw error;}
 const sourceRoot=join(base,source);
 let searchRoot=base;
 try{if((await stat(sourceRoot)).isDirectory())searchRoot=sourceRoot;}catch(error){if(error.code!=="ENOENT")throw error;}
 const entries=await readdir(searchRoot,{withFileTypes:true}),matches=[];
 for(const entry of entries){
  if(!entry.isDirectory()||!/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$/.test(entry.name))continue;
  const directory=join(searchRoot,entry.name),manifestPath=join(directory,"manifest.bin");
  let bytes;
  try{
   const info=await lstat(manifestPath);
   if(!info.isFile()||info.isSymbolicLink())throw Error("Invalid encrypted manifest path");
   bytes=await readFile(manifestPath);
  }catch(error){if(error.code==="ENOENT")continue;throw error;}
  if(hash(bytes)===expectedManifestSha256)matches.push(directory);
 }
 assert(matches.length===1,"Could not identify exactly one encrypted set matching the trusted checksum");
 return matches[0];
}

async function verifyFile(root,relative,expectedBytes,expectedHash){
 const path=safeArchivePath(relative);
 assert(path&&Number.isSafeInteger(Number(expectedBytes))&&Number(expectedBytes)>=0&&SHA256.test(expectedHash),"Invalid captured file metadata");
 const file=join(root,...path.split("/"));
 const info=await lstat(file);
 assert(info.isFile()&&!info.isSymbolicLink()&&info.size===Number(expectedBytes),"Restored file size or type mismatch");
 assert(await hashFile(file)===expectedHash,"Restored file checksum mismatch");
 return path;
}

async function verifyPayload(payload,source,listing){
 const captureBytes=await readFile(join(payload,"capture.json"));
 assert(captureBytes.length>0&&captureBytes.length<=32*1024*1024,"Invalid capture metadata size");
 let capture;
 try{capture=JSON.parse(captureBytes.toString("utf8").replace(/^\uFEFF/,""));}catch{throw Error("Invalid capture metadata");}
 assert(capture?.version===1&&capture.group===source&&capture.ref===SOURCES[source]&&capture.captureKind==="full","Capture is not a full set for the selected source");
 assert(Array.isArray(capture.databaseFiles)&&Array.isArray(capture.adminFiles)&&Array.isArray(capture.buckets)&&Array.isArray(capture.objects),"Capture metadata is incomplete");
 const required=["roles.sql","schema.sql","data.sql","auth-data.sql","managed-schema-reference.sql"];
 const databaseFiles=new Set(),adminFiles=new Set(),storageFiles=new Set(),expectedFiles=new Set(["capture.json"]);
 for(const entry of capture.databaseFiles){
  const path=await verifyFile(payload,entry.path,entry.bytes,entry.sha256);
  assert(!databaseFiles.has(path),"Duplicate database file metadata");databaseFiles.add(path);expectedFiles.add(path);
 }
 assert(required.every(name=>databaseFiles.has(name)),"A required database export is missing");
 for(const entry of capture.adminFiles){
  const path=await verifyFile(join(payload,"project-admin"),entry.path,entry.bytes,entry.sha256);
  assert(!adminFiles.has(path),"Duplicate project-admin file metadata");adminFiles.add(path);expectedFiles.add("project-admin/"+path);
 }
 assert(adminFiles.has("supabase/config.toml")&&adminFiles.has("supabase/functions/deployed-functions.json"),"Project configuration or function inventory is missing");
 let storageBytes=0;
 for(const entry of capture.objects){
  const path=await verifyFile(payload,entry.file,entry.size,entry.sha256);
  assert(path.startsWith("storage/")&&!storageFiles.has(path),"Invalid or duplicate Storage object payload");
  storageFiles.add(path);expectedFiles.add(path);storageBytes+=Number(entry.size);
 }
 assert(capture.objects.length===0||storageFiles.size===capture.objects.length,"Storage payload is incomplete");
 assert(listing.files.size===expectedFiles.size&&[...expectedFiles].every(path=>listing.files.has(path)),"Archive files do not match captured metadata");
 const expectedDirectories=new Set(["","project-admin","storage"]);
 for(const path of expectedFiles){
  let parent=dirname(path).replaceAll("\\","/");
  while(parent!=="."){
   expectedDirectories.add(parent);
   const next=dirname(parent).replaceAll("\\","/");
   if(next===parent)break;
   parent=next;
  }
 }
 assert([...listing.directories].every(path=>expectedDirectories.has(path))&&[...expectedDirectories].every(path=>listing.directories.has(path)),"Archive directory layout does not match captured metadata");
 return {capture,counts:{databaseFiles:databaseFiles.size,projectFiles:adminFiles.size,storageObjects:storageFiles.size,storageBytes}};
}

export async function prepareFullRestore({source,encryptedDirectory,handoffText,recipientPrivateKey,outputDirectory,tarCommand="tar"}){
 assert(Object.hasOwn(SOURCES,source),"Invalid recovery source");
 const expectedManifestSha256=parseTrustedFullChecksum(handoffText,source);
 const encrypted=await findEncryptedSetDirectory(encryptedDirectory,source,expectedManifestSha256),output=resolve(outputDirectory);
 const fromEncrypted=relative(encrypted,output);
 assert(encrypted!==output&&(fromEncrypted===".."||fromEncrypted.startsWith(".."+sep)||isAbsolute(fromEncrypted)),"Restore output must be separate from encrypted input");
 const outputInfo=await lstat(output);
 assert(outputInfo.isDirectory()&&!outputInfo.isSymbolicLink()&&(await readdir(output)).length===0,"Restore output must be a new, empty restricted directory");
 const manifestBytes=await readFile(join(encrypted,"manifest.bin"));
 assert(hash(manifestBytes)===expectedManifestSha256,"Manifest checksum does not match the offline handoff");
 const manifest=validateManifest(JSON.parse(manifestBytes.toString("utf8")));
 assert(manifest.source===source,"Manifest source does not match the selected source");
 const fingerprint=hash(createPublicKey(recipientPrivateKey).export({type:"spki",format:"der"}));
 assert(manifest.keyFingerprint===fingerprint,"Offline private key does not match the manifest recipient");
 const work=join(output,"work"),payload=join(output,"payload"),archive=join(work,"recovery.tar.gz");
 let success=false;
 await mkdir(work,{mode:0o700});
 try{
  await mkdir(payload,{mode:0o700});
  await decryptArchive({directory:encrypted,output:archive,recipientPrivateKey,expectedManifestSha256});
  const listingText=execFileSync(tarCommand,["-tzf",archive],{encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024});
  const detailsText=execFileSync(tarCommand,["-tvzf",archive],{encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024});
  const listing=validateArchiveListing(listingText,detailsText);
  execFileSync(tarCommand,["-xzf",archive,"-C",payload],{stdio:["ignore","pipe","pipe"],maxBuffer:16*1024*1024});
  const verified=await verifyPayload(payload,source,listing);
  const report={format:"branchline-backup-vault-restore-preflight-v1",source,captureKind:"full",captureId:manifest.id,manifestSha256:expectedManifestSha256,verifiedAt:new Date().toISOString(),archiveBytes:(await stat(archive)).size,counts:verified.counts};
  await writeFile(join(output,"restore-preflight.json"),JSON.stringify(report,null,2)+"\n",{encoding:"utf8",mode:0o600,flag:"wx"});
  success=true;
  return {report,payloadDirectory:payload};
 }finally{
  await rm(work,{recursive:true,force:true});
  if(!success)await rm(payload,{recursive:true,force:true});
 }
}

async function main(args){
 assert(args.length===5,"Usage: backup-vault-restore-preflight.mjs <source> <encrypted-set-dir> <handoff.json> <private-key.pem> <empty-output-dir>");
 const [source,encryptedDirectory,handoffFile,privateKeyFile,outputDirectory]=args;
 let passphrase=process.env.BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE;
 delete process.env.BRANCHLINE_RESTORE_PRIVATE_KEY_PASSPHRASE;
 assert(typeof passphrase==="string","Run scripts/backup-vault-restore-offline.ps1 to enter the key passphrase locally");
 let privateKey;
 try{
  const options={key:await readFile(privateKeyFile,"utf8")};
  if(passphrase)options.passphrase=passphrase;
  privateKey=createPrivateKey(options);
 }catch{throw Error("Could not load the offline private key");}
 passphrase="";
 const result=await prepareFullRestore({source,encryptedDirectory,handoffText:await readFile(handoffFile,"utf8"),recipientPrivateKey:privateKey,outputDirectory});
 console.log(JSON.stringify({status:"RESTORE_PREFLIGHT_PASS",source:result.report.source,captureId:result.report.captureId,manifestSha256:result.report.manifestSha256,...result.report.counts,payloadDirectory:result.payloadDirectory}));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{await main(process.argv.slice(2));}catch(error){console.error(error instanceof Error?error.message:"Restore preflight failed");process.exitCode=1;}
}
