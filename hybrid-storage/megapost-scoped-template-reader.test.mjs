import test from 'node:test';
import assert from 'node:assert/strict';
import {createMegaPostScopedTemplateReader,MEGAPOST_ARTWORK_SQL} from './megapost-scoped-template-reader.mjs';
import {bindMegaPostTemplateShadowRead} from './megapost-template-shadow-read.mjs';
import {Buffer} from 'node:buffer';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
function fixture(){
 const t={resourceId:id(1),branch:'QA1',scope:'branch',scopeId:id(2),realm:'staging',subjectKey:'QA1',visibility:'legacy-branch-template'};
 const row={id:t.resourceId,scope:t.scope,revision:6,version:1,design_type:'object',has_artwork:true,artwork:'data:image/png;base64,iVBORw0KGgo='};
 const state={role:'branchline_megapost_template_reader_staging',read_only:'on',row_security:'on'};
 let released,connects=0;const calls=[];
 const opts={environment:'staging',enabled:true,trustedContext:t,authorizeContext:async()=>true,pool:{connect:async()=>{connects++;return {query:async(q,p)=>{
  calls.push([q,p]);if(q.startsWith('select current_user'))return {rows:[state]};if(q===MEGAPOST_ARTWORK_SQL)return{rows:[row]};return{rows:[]};},release:x=>{released=x;}};}}};
 return {t,row,state,calls,opts,request:{...t,legacyRevision:6},connects:()=>connects,released:()=>released};
}
test('exact read-only scoped projection and local context',async()=>{const f=fixture();const result=await createMegaPostScopedTemplateReader(f.opts).readCurrent(f.request);
 assert.deepEqual(result,{id:f.t.resourceId,scope:'branch',revision:6,document:{version:1,design:{backgroundArtwork:f.row.artwork}}});
 assert.equal(f.calls[0][0],'begin read only');assert.deepEqual(f.calls[2][1],[f.t.resourceId,'branch','6','QA1']);assert.deepEqual(f.calls[3],[MEGAPOST_ARTWORK_SQL,[f.t.resourceId,'branch',6,'QA1']]);assert.equal(f.calls[4][0],'commit');assert.equal(f.released(),false);});
test('disabled, wrong resource, cross branch, wrong scope and invalid revision rejected without pool',async()=>{const f=fixture();for(const patch of [{branch:'QA2'},{resourceId:id(9)},{scope:'company'},{legacyRevision:0}])await assert.rejects(createMegaPostScopedTemplateReader(f.opts).readCurrent({...f.request,...patch}));await assert.rejects(createMegaPostScopedTemplateReader({...f.opts,enabled:false}).readCurrent(f.request));assert.equal(f.connects(),0);});
test('wrong effective role or transaction security prevents source query',async()=>{for(const [k,v] of [['role','postgres'],['read_only','off'],['row_security','off']]){const f=fixture();f.state[k]=v;await assert.rejects(createMegaPostScopedTemplateReader(f.opts).readCurrent(f.request));assert.equal(f.calls.some(([q])=>q===MEGAPOST_ARTWORK_SQL),false);assert.equal(f.released(),true);}});
test('foreign resource result discarded',async()=>{const f=fixture();f.row.id=id(9);await assert.rejects(createMegaPostScopedTemplateReader(f.opts).readCurrent(f.request));assert.equal(f.released(),true);});
test('revocation before the read and after the query',async()=>{const f=fixture();let n=0;f.opts.authorizeContext=async()=>++n===1;await assert.rejects(createMegaPostScopedTemplateReader(f.opts).readCurrent(f.request));assert.equal(f.calls.at(-1)[0],'rollback');assert.equal(f.released(),true);});
test('scoped reader composes directly with shadow bridge using independent source and legacy',async()=>{const f=fixture(),t={...f.t,actor:id(3),authSessionId:id(4),appSessionId:id(5),role:'BRANCH_ADMIN',legacyRole:''};
 const reader=createMegaPostScopedTemplateReader(f.opts),legacy={id:t.resourceId,scope:t.scope,revision:6,document:{version:1,design:{backgroundArtwork:f.row.artwork}},name:'Synthetic'};
 const events=[];const bridge=bindMegaPostTemplateShadowRead({environment:'staging',enabled:true,trustedContext:t,
  recheck:async()=>({...t,app:'megapost',authSessionVerified:true,appSessionVerified:true,active:true,mustChangePassword:false,releaseEnabled:true,branchAuthorized:true,legacyReadAllowed:true,scopeApproved:true}),
  legacyRead:async()=>legacy,readCurrent:reader.readCurrent,lookupVerifiedMapping:async req=>({...req,state:'verified',app:'megapost',shadowRevision:'1'}),
  readShadow:async req=>({resourceId:req.resourceId,scopeId:req.scopeId,revision:'1',mimeType:'image/png',bytes:Buffer.from('iVBORw0KGgo=','base64')}),report:async e=>events.push(e)});
 assert.equal(await bridge.read(),legacy);assert.equal(f.connects(),2);assert.deepEqual(events,[{app:'megapost',outcome:'match'}]);});
