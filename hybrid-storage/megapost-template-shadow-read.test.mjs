import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {bindMegaPostTemplateShadowRead} from './megapost-template-shadow-read.mjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const bytes=Buffer.from([137,80,78,71,13,10,26,10]);
const data='data:image/png;base64,'+bytes.toString('base64');
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(scope='branch'){
 const context={actor:id(1),authSessionId:id(2),appSessionId:id(3),role:'BRANCH_USER',legacyRole:'TEAM LEADER',
    branch:'QA1',realm:'integration-staging',resourceId:id(4),scope,scopeId:id(5),subjectKey:scope==='branch'?'QA1':'company',
    visibility:scope==='company'?'legacy-company-template':'legacy-branch-template'};
 const legacy={id:id(4),scope,revision:4,document:{version:1,design:{backgroundArtwork:data}},name:'Synthetic',can_edit:false};
 const live={...context,app:'megapost',authSessionVerified:true,appSessionVerified:true,active:true,mustChangePassword:false,
    releaseEnabled:true,branchAuthorized:true,legacyReadAllowed:true,scopeApproved:true};
 const counts={legacy:0,current:0,mapping:0,shadow:0},events=[];
 const opts={environment:'staging',enabled:true,trustedContext:context,recheck:async()=>live,
   legacyRead:async()=>{counts.legacy++;return legacy;},readCurrent:async()=>{counts.current++;return legacy;},
   lookupVerifiedMapping:async req=>{counts.mapping++;return {...req,app:'megapost',state:'verified',shadowRevision:'1'};},
   readShadow:async req=>{counts.shadow++;return {resourceId:req.resourceId,scopeId:req.scopeId,revision:'1',mimeType:'image/png',bytes};},
   report:async x=>events.push(x)};
 return {context,legacy,live,counts,events,opts};
}
for(const scope of ['branch','company'])test('shared '+scope+' artwork independently matches, legacy only',async()=>{
 const f=fixture(scope);const result=await bindMegaPostTemplateShadowRead(f.opts).read();
 assert.equal(result,f.legacy);assert.deepEqual(f.counts,{legacy:1,current:2,mapping:1,shadow:1});assert.deepEqual(f.events,[{app:'megapost',outcome:'match'}]);
});
test('disabled skips shadow and lookup; preserves legacy',async()=>{const f=fixture();delete f.opts.enabled;assert.equal(await bindMegaPostTemplateShadowRead(f.opts).read(),f.legacy);assert.deepEqual(f.counts,{legacy:1,current:0,mapping:0,shadow:0});});
test('production or personal template rejected before I/O',async()=>{const f=fixture();assert.throws(()=>bindMegaPostTemplateShadowRead({...f.opts,environment:'production'}));assert.throws(()=>bindMegaPostTemplateShadowRead({...f.opts,trustedContext:{...f.context,scope:'personal'}}));assert.equal(f.counts.legacy,0);});
test('unauthorized branch, session, lower role and release denial',async()=>{
 for(const [key,value] of [['branch','QA2'],['appSessionVerified',false],['role','BRANCH_ADMIN'],['releaseEnabled',false],['scopeApproved',false]]){
  const f=fixture();f.live[key]=value;await assert.rejects(bindMegaPostTemplateShadowRead(f.opts).read(),/DENIED/);assert.equal(f.counts.legacy,0);
 }
 const f=fixture();assert.throws(()=>bindMegaPostTemplateShadowRead({...f.opts,trustedContext:{...f.context,legacyRole:'PS'}}));
});
test('mapping mismatch never reads shadow',async()=>{const f=fixture();f.opts.lookupVerifiedMapping=async req=>({...req,app:'megapost',state:'verified',shadowRevision:'1',scopeId:id(9)});assert.equal(await bindMegaPostTemplateShadowRead(f.opts).read(),f.legacy);assert.equal(f.counts.shadow,0);assert.equal(f.events[0].outcome,'mapping-mismatch');});
test('wrong version, bytes and MIME deny parity, retain legacy',async()=>{for(const override of [{revision:'2'},{bytes:Buffer.from('wrong')},{mimeType:'image/webp'}]){const f=fixture();f.opts.readShadow=async req=>({resourceId:req.resourceId,scopeId:req.scopeId,revision:'1',mimeType:'image/png',bytes,...override});assert.equal(await bindMegaPostTemplateShadowRead(f.opts).read(),f.legacy);assert.equal(f.events[0].outcome,'checksum-mismatch');}});
test('resource revision changed during read fails parity',async()=>{const f=fixture();let n=0;f.opts.readCurrent=async()=>({...f.legacy,revision:++n===1?4:5});assert.equal(await bindMegaPostTemplateShadowRead(f.opts).read(),f.legacy);assert.equal(f.events[0].outcome,'shadow-unavailable');});
test('revocation while reading never returns legacy content',async()=>{const f=fixture();f.opts.readShadow=async req=>{f.live.active=false;return {resourceId:req.resourceId,scopeId:req.scopeId,revision:'1',mimeType:'image/png',bytes};};await assert.rejects(bindMegaPostTemplateShadowRead(f.opts).read(),/DENIED/);assert.equal(f.events.length,0);});
test('absent artwork does not copy or inspect device templates',async()=>{const f=fixture();delete f.legacy.document.design.backgroundArtwork;await bindMegaPostTemplateShadowRead(f.opts).read();assert.equal(f.events[0].outcome,'no-artwork');assert.equal(f.counts.mapping,0);});
test('noncanonical base64 rejected as parity unavailable',async()=>{const f=fixture();f.legacy.document.design.backgroundArtwork=data.replace(/=+$/,'');await bindMegaPostTemplateShadowRead(f.opts).read();assert.equal(f.events[0].outcome,'shadow-unavailable');assert.equal(f.counts.mapping,0);});
test('wrong legacy resource cannot be returned; one request instance is single use',async()=>{let f=fixture();f.legacy.id=id(9);await assert.rejects(bindMegaPostTemplateShadowRead(f.opts).read(),/DENIED/);f=fixture();const b=bindMegaPostTemplateShadowRead(f.opts);await b.read();await assert.rejects(b.read(),/DENIED/);});
test('mapping pins binary and original text digests',async()=>{const f=fixture();f.opts.lookupVerifiedMapping=async req=>{assert.equal(req.sha256,hash(bytes));assert.equal(req.textSha256,hash(Buffer.from(data)));return null;};await bindMegaPostTemplateShadowRead(f.opts).read();assert.equal(f.events[0].outcome,'mapping-missing');});
