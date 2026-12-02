// Encrypt compressed local archives for the private backup vault.
// Backup jobs receive ONLY the recipient public key; private key stays offline.
import {createCipheriv,createDecipheriv,createHash,createPublicKey,publicEncrypt,privateDecrypt,randomBytes,constants} from "node:crypto";
import {readFile,writeFile,mkdir,open,stat,unlink} from "node:fs/promises";
import {join} from "node:path";
const MAX_CHUNK=32*1024*1024;
const groups=new Set(["sales","ptg","megaframe","flyer"]);
export const hash=b=>createHash("sha256").update(b).digest("hex");
const require=(ok,message)=>{if(!ok)throw Error(message);};
const validId=x=>typeof x==="string"&&/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}$/.test(x);
const aad=(source,id,index)=>Buffer.from("branchline-vault-v1|"+source+"|"+id+"|"+index);
export async function encryptArchive({source,archive,output,recipientPublicKey,chunkBytes=MAX_CHUNK}){
 require(groups.has(source),"Invalid source group");
 require(Number.isSafeInteger(chunkBytes)&&chunkBytes>0&&chunkBytes<=MAX_CHUNK,"Invalid chunk size");
 const key=createPublicKey(recipientPublicKey);
 require(key.asymmetricKeyType==="rsa"&&key.asymmetricKeyDetails.modulusLength>=3072,"RSA public key must be at least 3072 bits");
 const id=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z")+"-"+randomBytes(8).toString("hex");
 const dir=join(output,source,id);await mkdir(dir,{recursive:true,mode:0o700});
 const dataKey=randomBytes(32);
 const wrapped=publicEncrypt({key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:"sha256"},dataKey);
 const fingerprint=hash(key.export({type:"spki",format:"der"}));
 const chunks=[];let ciphertextBytes=0;
 const file=await open(archive,"r");
 try{
  const initial=await file.stat(),size=initial.size;
  require(size>0,"Empty archive");
  for(let pos=0,index=0;pos<size;index++){
   const plain=Buffer.allocUnsafe(Math.min(size-pos,chunkBytes));let filled=0;
   try{
    while(filled<plain.length){const {bytesRead}=await file.read(plain,filled,plain.length-filled,pos+filled);require(bytesRead>0,"Archive changed during capture");filled+=bytesRead;}
    pos+=filled;
    const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",dataKey,nonce);cipher.setAAD(aad(source,id,index));
    const ciphertext=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
    const name=String(index).padStart(6,"0")+".bin";await writeFile(join(dir,name),ciphertext,{mode:0o600,flag:"wx"});
    chunks.push({index,name,nonce:nonce.toString("base64"),bytes:ciphertext.length,sha256:hash(ciphertext)});
    ciphertextBytes+=ciphertext.length;
   }finally{plain.fill(0);}
  }
  const final=await file.stat();require(final.size===size&&final.mtimeMs===initial.mtimeMs,"Archive changed during capture");
 }finally{await file.close();dataKey.fill(0);}
 const manifest={version:1,source,id,keyFingerprint:fingerprint,wrappedKey:wrapped.toString("base64"),ciphertextBytes,chunks};
 const manifestBytes=Buffer.from(JSON.stringify(manifest));
 await writeFile(join(dir,"manifest.bin"),manifestBytes,{mode:0o600,flag:"wx"});
 return {dir,manifest,manifestSha256:hash(manifestBytes)};
}
export function validateManifest(m){
 require(m?.version===1&&groups.has(m.source)&&validId(m.id),"Invalid manifest identity");
 require(/^[a-f0-9]{64}$/.test(m.keyFingerprint)&&typeof m.wrappedKey==="string"&&m.wrappedKey.length<=4096,"Invalid recipient");
 require(Array.isArray(m.chunks)&&m.chunks.length>0&&m.chunks.length<100000,"Invalid chunk list");
 let total=0;const nonces=new Set();
 for(const [i,c] of m.chunks.entries()){
  require(c.index===i&&c.name===String(i).padStart(6,"0")+".bin"&&typeof c.nonce==="string"&&Buffer.from(c.nonce,"base64").length===12&&!nonces.has(c.nonce),"Invalid chunk ordering or nonce");
  require(Number.isSafeInteger(c.bytes)&&c.bytes>16&&c.bytes<=MAX_CHUNK+16&&/^[a-f0-9]{64}$/.test(c.sha256),"Invalid chunk metadata");
  total+=c.bytes;nonces.add(c.nonce);
 }
 require(total===m.ciphertextBytes,"Manifest size mismatch");
 return m;
}
export async function decryptArchive({directory,output,recipientPrivateKey,expectedManifestSha256}){
 require(typeof expectedManifestSha256==="string"&&/^[a-f0-9]{64}$/.test(expectedManifestSha256),"Trusted manifest checksum required");
 const bytes=await readFile(join(directory,"manifest.bin"));require(hash(bytes)===expectedManifestSha256,"Manifest checksum mismatch");
 const m=validateManifest(JSON.parse(bytes)),key=privateDecrypt({key:recipientPrivateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:"sha256"},Buffer.from(m.wrappedKey,"base64"));
 require(key.length===32,"Invalid data key");
 let f;
 try{
  f=await open(output,"wx",0o600);
  for(const c of m.chunks){
   const data=await readFile(join(directory,c.name));require(data.length===c.bytes&&hash(data)===c.sha256,"Chunk checksum mismatch");
   const d=createDecipheriv("aes-256-gcm",key,Buffer.from(c.nonce,"base64"));d.setAAD(aad(m.source,m.id,c.index));d.setAuthTag(data.subarray(-16));
   const plain=Buffer.concat([d.update(data.subarray(0,-16)),d.final()]);await f.writeFile(plain);plain.fill(0);
  }
 }catch(e){if(f){await f.close();f=undefined;await unlink(output).catch(()=>{});}throw e;}finally{key.fill(0);if(f)await f.close();}
 return {source:m.source,id:m.id,bytes:(await stat(output)).size};
}
