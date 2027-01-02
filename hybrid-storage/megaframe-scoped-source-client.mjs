import {MEGAFRAME_ARTWORK_QUERIES} from './megaframe-artwork-copy.mjs';

const role='branchline_megaframe_source_staging';
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const denied=()=>Error('FRAME_SOURCE_CONTEXT_DENIED');
const unavailable=()=>Error('FRAME_SOURCE_QUERY_UNAVAILABLE');

/** One exact resource and actor per trusted backend request. The pool must
 * already establish the dedicated reader role. It is never a DB-owner pool,
 * public API credential, or a pool selected by a browser. authorizeContext
 * must recheck the authoritative current app/migration identity and resource.
 * Nothing here provisions roles, changes the source, or exposes a route. */
export function createMegaFrameScopedSourceClient({environment,enabled=false,pool,collection,resourceId,actor,authorizeContext}={}){
  if(environment!=='staging'||!Object.hasOwn(MEGAFRAME_ARTWORK_QUERIES,collection)||!uuid(resourceId)||!uuid(actor)||
     typeof pool?.connect!=='function'||typeof authorizeContext!=='function')throw denied();
  const context=Object.freeze({collection,resourceId,actor});
  const queries=MEGAFRAME_ARTWORK_QUERIES[collection];
  async function authorize(){
    try{if(await authorizeContext(context)===true)return;}catch{}
    throw denied();
  }
  async function query(sql,args){
    if(enabled!==true||!Array.isArray(args)||args.length!==1||args[0]!==resourceId||
       (sql!==queries.metadata&&sql!==queries.data))throw denied();
    await authorize();
    let c;
    try{c=await pool.connect();}catch{throw unavailable();}
    let opened=false,discard=false;
    try{
      await c.query('begin read only');opened=true;
      const check=await c.query("select current_user as role,current_setting('transaction_read_only') as read_only,current_setting('row_security') as row_security");
      if(check.rows?.length!==1||check.rows[0].role!==role||check.rows[0].read_only!=='on'||check.rows[0].row_security!=='on')throw unavailable();
      await c.query("select set_config('branchline_megaframe.collection',$1,true),set_config('branchline_megaframe.resource_id',$2,true),set_config('branchline_megaframe.actor',$3,true),set_config('statement_timeout','5000',true)",[collection,resourceId,actor]);
      const result=await c.query(sql,[resourceId]);
      if(!Array.isArray(result?.rows)||result.rows.length>1||result.rows.some(r=>r.id!==resourceId||
        (collection==='private'?r.owner_id!==actor:r.owner_id!=null)))throw unavailable();
      await authorize();
      await c.query('commit');opened=false;
      await authorize();
      return {rows:result.rows};
    }catch{
      discard=true;
      if(opened)try{await c.query('rollback');}catch{}
      throw unavailable();
    }finally{c.release(discard);}
  }
  return Object.freeze({query});
}
