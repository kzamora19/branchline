-- Run on the isolated staging registry only; no durable synthetic rows.
do $test$
declare
  a uuid; b uuid; object_a uuid; f uuid; request_key uuid:=gen_random_uuid();
  blocked boolean;
begin
  if (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='branchline_files' and c.relkind='r' and c.relname in ('scopes','objects','files','versions','operations','audit_events') and c.relrowsecurity) <> 6 then
    raise exception 'FAIL: expected six RLS-enabled tables';
  end if;
  if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) roles(r)
     cross join (select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='branchline_files' and c.relkind='r') tabs
     where has_schema_privilege(roles.r,'branchline_files','USAGE')
       or has_table_privilege(roles.r,tabs.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) then
    raise exception 'FAIL: unintended API or service-role access';
  end if;
  begin
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
      values('megaframe','synthetic','branch','test-a') returning id into a;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
      values('megaframe','synthetic','branch','test-b') returning id into b;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(a,repeat('a',64),104,'application/json','synthetic_object_a','synthetic_folder_a',now())
      returning id into object_a;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(b,repeat('a',64),104,'application/json','synthetic_object_b','synthetic_folder_b',now());
    blocked:=false;
    begin
      insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(a,repeat('a',64),104,'application/json','synthetic_dup_object','synthetic_folder_a',now());
    exception when unique_violation then blocked:=true;
    end;
    if not blocked then raise exception 'FAIL: same-scope duplicate accepted'; end if;
    insert into branchline_files.files(scope_id,logical_key,display_name,file_kind,owner_subject)
      values(b,'synthetic-key','sample.json','project','test-owner') returning id into f;
    blocked:=false;
    begin
      insert into branchline_files.versions(file_id,scope_id,revision,object_id,actor_subject)
        values(f,b,1,object_a,'test-owner');
    exception when foreign_key_violation then blocked:=true;
    end;
    if not blocked then raise exception 'FAIL: cross-scope revision accepted'; end if;
    blocked:=false;
    begin
      insert into branchline_files.files(scope_id,logical_key,display_name,file_kind,owner_subject)
        values(a,'backup','backup.zip','encrypted-system-backup','test-owner');
    exception when check_violation then blocked:=true;
    end;
    if not blocked then raise exception 'FAIL: backup archive kind accepted'; end if;
    insert into branchline_files.operations(scope_id,actor_subject,request_id,request_sha256,action)
      values(a,'test-owner',request_key,repeat('b',64),'upload');
    blocked:=false;
    begin
      insert into branchline_files.operations(scope_id,actor_subject,request_id,request_sha256,action)
        values(a,'test-owner',request_key,repeat('c',64),'upload');
    exception when unique_violation then blocked:=true;
    end;
    if not blocked then raise exception 'FAIL: duplicate request accepted'; end if;
    blocked:=false;
    begin
      insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
        values(a,'invalid',10,'application/json','synthetic_bad_object','synthetic_folder_a',now());
    exception when check_violation then blocked:=true;
    end;
    if not blocked then raise exception 'FAIL: invalid checksum accepted'; end if;
    -- Roll back the inner subtransaction deliberately; only this private sentinel is caught.
    raise exception using errcode='Z0001',message='Synthetic tests passed; discard fixtures';
  exception when sqlstate 'Z0001' then null;
  end;
end
$test$;
select 'PASS' as result, 8 as checks,
 (select count(*) from branchline_files.scopes) as persisted_scope_count,
 (select count(*) from branchline_files.files) as persisted_file_count,
 (select count(*) from branchline_files.objects) as persisted_object_count;
