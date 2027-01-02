const role='branchline_megapost_template_reader_staging';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
const deny=()=>Error('MEGAPOST_SOURCE_CONTEXT_DENIED');
const unavailable=()=>Error('MEGAPOST_SOURCE_UNAVAILABLE');
const validRevision=x=>Number.isSafeInteger(x)&&x>=1&&x<=2147483647;
const fields=['resourceId','branch','scope','scopeId','realm','subjectKey','visibility'];
export const MEGAPOST_ARTWORK_SQL=`select id::text as id,library_scope as scope,revision,
 document->'version' as version, jsonb_typeof(document->'design') as design_type,
 coalesce((document->'design') ? 'backgroundArtwork',false) as has_artwork,
 document->'design'->'backgroundArtwork' as artwork
 from megapost.templates where id=$1::uuid and library_scope=$2 and revision=$3::integer
 and ((library_scope='branch' and branch_code=$4) or (library_scope='company' and branch_code is null))`;

// Must be instantiated only in a trusted, authenticated server request. The
// pool must set the exact separately provisioned NOLOGIN role; the trusted
// authorize callback must independently validate fresh session, exact legacy
// branch/company access and reviewed registry scope on every call. No caller SQL.
export function createMegaPostScopedTemplateReader({environment,enabled=false,pool,trustedContext,authorizeContext}={}){
 const t=Object.freeze(Object.fromEntries(fields.map(k=>[k,trustedContext?.[k]])));
 if(environment!=='staging'||!uuid(t.resourceId)||!uuid(t.scopeId)||typeof t.branch!=='string'||!t.branch||t.branch.length>40||
  !['branch','company'].includes(t.scope)||t.visibility!==(t.scope==='branch'?'legacy-branch-template':'legacy-company-template')||
  (t.scope==='branch'&&t.subjectKey!==t.branch)||[t.realm,t.subjectKey].some(v=>typeof v!=='string'||!v||v.length>160)||
  typeof pool?.connect!=='function'||typeof authorizeContext!=='function')throw deny();
 async function authorize(r){try{if(await authorizeContext(Object.freeze({...t,legacyRevision:r}))===true)return;}catch{}throw deny();}
 async function readCurrent(request){
  if(enabled!==true||!request||fields.some(k=>request[k]!==t[k])||!validRevision(request.legacyRevision))throw deny();
  const r=request.legacyRevision;await authorize(r);
  let c;try{c=await pool.connect();}catch{throw unavailable();}
  let opened=false,discard=false;
  try{
   await c.query('begin read only');opened=true;
   const state=await c.query("select current_user as role,current_setting('transaction_read_only') as read_only,current_setting('row_security') as row_security");
   if(state.rows?.length!==1||state.rows[0].role!==role||state.rows[0].read_only!=='on'||state.rows[0].row_security!=='on')throw unavailable();
   await c.query("select set_config('branchline_megapost.resource_id',$1,true),set_config('branchline_megapost.scope',$2,true),set_config('branchline_megapost.revision',$3,true),set_config('branchline_megapost.branch',$4,true),set_config('statement_timeout','5000',true)",[t.resourceId,t.scope,String(r),t.branch]);
   const result=await c.query(MEGAPOST_ARTWORK_SQL,[t.resourceId,t.scope,r,t.branch]);
   if(!Array.isArray(result?.rows)||result.rows.length>1)throw unavailable();
   const row=result.rows[0];
   if(row&&(row.id!==t.resourceId||row.scope!==t.scope||row.revision!==r||row.version!==1||row.design_type!=='object'||
     typeof row.has_artwork!=='boolean'||(row.has_artwork&&(typeof row.artwork!=='string'||row.artwork.length>2800000))||(!row.has_artwork&&row.artwork!==null)))throw unavailable();
   await authorize(r);await c.query('commit');opened=false;await authorize(r);
   if(!row)return null;
   return Object.freeze({id:row.id,scope:row.scope,revision:row.revision,document:Object.freeze({version:1,design:Object.freeze(row.has_artwork?{backgroundArtwork:row.artwork}:{})})});
  }catch{discard=true;if(opened)try{await c.query('rollback');}catch{}throw unavailable();}finally{c.release(discard);}
 }
 return Object.freeze({readCurrent});
}
