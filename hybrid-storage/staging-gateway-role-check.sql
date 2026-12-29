-- Isolated staging only. The administrator test grant, synthetic scopes,
-- operations, versions and all other rows roll back in the subtransaction.
do $test$
declare s uuid; t uuid; w uuid:=gen_random_uuid(); d uuid:=gen_random_uuid(); restore_id uuid:=gen_random_uuid();
  l uuid; b jsonb; actor text:='synthetic-actor-a'; h text:=repeat('a',64); req text:=repeat('b',64); blocked boolean;
begin
  if exists(select 1 from pg_roles where rolname='branchline_storage_gateway_staging' and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb)) then raise exception 'ROLE_TOO_PRIVILEGED'; end if;
  if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(n) where pg_has_role(r.n,'branchline_storage_gateway_staging','MEMBER')) then raise exception 'PUBLIC_API_ROLE_MEMBER'; end if;
  if has_table_privilege('branchline_storage_gateway_staging','branchline_files.migration_copies','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then raise exception 'MIGRATION_LEDGER_ACCESS'; end if;
  if exists(select 1 from pg_class c join pg_namespace n on c.relnamespace=n.oid where n.nspname in ('public','auth','storage') and c.relkind in ('r','v','m','p') and has_schema_privilege('branchline_storage_gateway_staging',n.oid,'USAGE') and has_table_privilege('branchline_storage_gateway_staging',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) then raise exception 'UNEXPECTED_SOURCE_SCHEMA_ACCESS'; end if;
  begin
    -- Pg17 creates a role-admin membership without SET by default. Temporarily
    -- grant the current database admin SET for this test, never an API role.
    execute format('grant branchline_storage_gateway_staging to %I with set true',current_user);
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key) values('branchline','synthetic-gateway-realm','branch','synthetic-branch-a') returning id into s;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key) values('branchline','synthetic-gateway-realm','branch','synthetic-branch-b') returning id into t;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at) values(t,h,10,'application/json','synthetic_drive_b','synthetic_parent_b',clock_timestamp());
    execute 'set local role branchline_storage_gateway_staging';
    if (select count(*) from branchline_files.scopes)<>0 or (select count(*) from branchline_files.objects)<>0 then raise exception 'EMPTY_CONTEXT_LEAK'; end if;
    perform set_config('branchline_files.app','branchline',true),set_config('branchline_files.realm','synthetic-gateway-realm',true),set_config('branchline_files.scope_type','branch',true),set_config('branchline_files.subject_key','synthetic-branch-a',true),set_config('branchline_files.actor',actor,true),set_config('branchline_files.scope_id','',true);
    if (select count(*) from branchline_files.scopes)<>1 or not exists(select 1 from branchline_files.scopes where id=s) then raise exception 'SCOPE_RESOLUTION_FAILED'; end if;
    if (select count(*) from branchline_files.objects)<>0 then raise exception 'UNRESOLVED_SCOPE_DATA_LEAK'; end if;
    perform set_config('branchline_files.scope_id',s::text,true);
    if exists(select 1 from branchline_files.scopes where id=t) or exists(select 1 from branchline_files.objects where scope_id=t) then raise exception 'CROSS_BRANCH_READ'; end if;
    -- Changing only the ID without the resolved application/realm/subject
    -- context cannot select a different branch or its data.
    perform set_config('branchline_files.scope_id',t::text,true);
    if (select count(*) from branchline_files.scopes)<>0 or (select count(*) from branchline_files.objects)<>0 then raise exception 'SCOPE_CONTEXT_MISMATCH_LEAK'; end if;
    perform set_config('branchline_files.scope_id',s::text,true);
    blocked:=false;
    begin
      perform branchline_files.reserve_operation(t,actor,gen_random_uuid(),req,'upload');
    exception when raise_exception then if sqlerrm='UNKNOWN_SCOPE' then blocked:=true; else raise; end if;
    end;
    if not blocked then raise exception 'CROSS_BRANCH_OPERATION'; end if;
    blocked:=false;
    begin
      insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at) values(t,repeat('c',64),10,'application/json','synthetic_attack_id','synthetic_parent_b',clock_timestamp());
    exception when insufficient_privilege then blocked:=true;
    end;
    if not blocked then raise exception 'CROSS_BRANCH_INSERT'; end if;
    b:=branchline_files.reserve_operation(s,actor,w,req,'upload');
    if b->>'state'<>'reserved' then raise exception 'RESERVATION_FAILED'; end if; l:=(b->>'lease')::uuid;
    b:=branchline_files.reserve_object(s,actor,w,l,h,12,'application/json','synthetic_parent_a','synthetic_drive_a');
    if b->>'fileId'<>'synthetic_drive_a' then raise exception 'OBJECT_RESERVATION_FAILED'; end if;
    b:=branchline_files.commit_write(s,actor,w,l,'test-key',0,'test.json','generated',h,12,'application/json','synthetic_parent_a','synthetic_drive_a');
    if b->>'revision'<>'1' then raise exception 'COMMIT_FAILED'; end if;
    if (select count(*) from branchline_files.objects)<>1 or (select count(*) from branchline_files.files)<>1 or (select count(*) from branchline_files.versions)<>1 then raise exception 'SCOPED_RECONCILIATION_FAILED'; end if;
    if branchline_files.reserve_operation(s,actor,w,req,'upload')->>'state'<>'committed' then raise exception 'REPLAY_FAILED'; end if;
    b:=branchline_files.reserve_operation(s,actor,d,req,'soft-delete'); l:=(b->>'lease')::uuid;
    if branchline_files.commit_visibility(s,actor,d,l,'test-key',1,false)->>'deleted'<>'true' then raise exception 'SOFT_DELETE_FAILED'; end if;
    b:=branchline_files.reserve_operation(s,actor,restore_id,req,'restore'); l:=(b->>'lease')::uuid;
    if branchline_files.commit_visibility(s,actor,restore_id,l,'test-key',2,true)->>'deleted'<>'false' then raise exception 'RESTORE_FAILED'; end if;
    if (select count(*) from branchline_files.versions)<>3 or (select count(*) from branchline_files.objects)<>1 then raise exception 'VERSION_RETENTION_FAILED'; end if;
    blocked:=false; begin delete from branchline_files.files where scope_id=s; exception when insufficient_privilege then blocked:=true; end;
    if not blocked then raise exception 'HARD_DELETE_NOT_DENIED'; end if;
    blocked:=false; begin update branchline_files.scopes set subject_key='synthetic-branch-b' where id=s; exception when insufficient_privilege then blocked:=true; end;
    if not blocked then raise exception 'SCOPE_MUTATION_NOT_DENIED'; end if;
    perform set_config('branchline_files.actor','synthetic-actor-other',true);
    if exists(select 1 from branchline_files.operations where request_id=w) then raise exception 'OTHER_ACTOR_OPERATION_LEAK'; end if;
    execute 'reset role';
    if (select count(*) from branchline_files.audit_events where scope_id=s and outcome='completed')<>3 then raise exception 'AUDIT_FAILED'; end if;
    raise exception using errcode='Z0001', message='rollback all temporary fixtures and test role grant';
  exception when sqlstate 'Z0001' then null;
  end;
end $test$;
select 'PASS' as result,(select count(*) from branchline_files.scopes) as persisted_scopes,(select count(*) from branchline_files.objects) as persisted_objects,(select count(*) from branchline_files.files) as persisted_files,(select count(*) from branchline_files.operations) as persisted_operations,pg_has_role(current_user,'branchline_storage_gateway_staging','SET') as admin_test_set_grant_persisted;
