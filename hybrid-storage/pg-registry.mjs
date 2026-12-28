/** Private PostgreSQL registry adapter. Expects a trusted parameterized query
 * client (e.g. a dedicated pool); never use a browser or general service key.
 * No connection string or credential is read by this module.
 */
export function createPgRegistry(client) {
  if(typeof client?.query!=='function') throw new TypeError('Private DB client required');
  const one=async(sql,args)=> (await client.query(sql,args)).rows[0]??null;
  const call=async(name,args)=>{
    // name is internal constant and arguments use parameters.
    const row=await one(`select branchline_files.${name}(${args.map((_,i)=>`$${i+1}`).join(',')}) as value`,args);
    if(row?.value==null) throw Error('REGISTRY_EMPTY_RESULT'); return row.value;
  };
  return Object.freeze({
    scope: async ({app,realm,scopeType,subjectKey})=>one(`select id from branchline_files.scopes
      where app=$1 and authority_realm=$2 and access_scope=$3 and subject_key=$4`,[app,realm,scopeType,subjectKey]),
    reserve: ({scopeId,actor,requestId,requestHash,action})=>call('reserve_operation',[scopeId,actor,requestId,requestHash,action]),
    reserveObject: ({scopeId,actor,requestId,lease,sha256,sizeBytes,mimeType,parentId,candidateId})=>
      call('reserve_object',[scopeId,actor,requestId,lease,sha256,sizeBytes,mimeType,parentId,candidateId]),
    commitWrite: ({scopeId,actor,requestId,lease,key,expectedRevision,name,kind,sha256,sizeBytes,mimeType,parentId,fileId})=>
      call('commit_write',[scopeId,actor,requestId,lease,key,expectedRevision,name,kind,sha256,sizeBytes,mimeType,parentId,fileId]),
    commitVisibility: ({scopeId,actor,requestId,lease,key,expectedRevision,restore})=>
      call('commit_visibility',[scopeId,actor,requestId,lease,key,expectedRevision,restore]),
    fail: ({scopeId,actor,requestId,lease,code,retryable})=>call('fail_operation',[scopeId,actor,requestId,lease,code,retryable]),
    lookup: async({scopeId,key,includeDeleted=false})=>one(`select f.logical_key as key,f.display_name as name,f.file_kind as kind,
      f.deleted_at is not null as deleted,v.revision::text as revision,o.drive_file_id as "fileId",o.drive_parent_id as "parentId",
      o.sha256,o.size_bytes::text as "sizeBytes",o.mime_type as "mimeType"
      from branchline_files.files f join lateral (select revision,object_id from branchline_files.versions
        where file_id=f.id order by revision desc limit 1) v on true
      join branchline_files.objects o on o.id=v.object_id and o.scope_id=f.scope_id
      where f.scope_id=$1 and f.logical_key=$2 and ($3::boolean or f.deleted_at is null)`,[scopeId,key,includeDeleted]),
    list: async({scopeId,after='',limit})=>(await client.query(`select f.logical_key as key,f.display_name as name,f.file_kind as kind,
      f.updated_at as "updatedAt",v.revision::text as revision,o.size_bytes::text as "sizeBytes",o.mime_type as "mimeType"
      from branchline_files.files f join lateral(select revision,object_id from branchline_files.versions where file_id=f.id
        order by revision desc limit 1) v on true join branchline_files.objects o on o.id=v.object_id and o.scope_id=f.scope_id
      where f.scope_id=$1 and f.deleted_at is null and f.logical_key>$2 order by f.logical_key limit $3`,[scopeId,after,limit])).rows,
    usage: async({scopeId})=>one(`select count(*)::text as objects,coalesce(sum(size_bytes),0)::text as "verifiedBytes"
      from branchline_files.objects where scope_id=$1`,[scopeId]),
    audit: async({scopeId,actor,action,outcome,code=null})=>{
      await client.query('insert into branchline_files.audit_events(scope_id,actor_subject,action,outcome,error_code) values($1,$2,$3,$4,$5)',[scopeId,actor,action,outcome,code]);
    }
  });
}
