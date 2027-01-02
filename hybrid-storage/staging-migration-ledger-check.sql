-- Staging-only shadow-copy tests; all fixtures intentionally roll back.
do $test$
declare
  s uuid; t uuid; x uuid; y uuid; z uuid; l uuid; l2 uuid; l3 uuid; a jsonb; blocked boolean; h text:=repeat('a',64);
begin
  if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     cross join (values('anon'),('authenticated'),('service_role')) roles(r)
     where n.nspname='branchline_files' and has_function_privilege(roles.r,p.oid,'EXECUTE')) then
    raise exception 'FAIL: exposed migration routines'; end if;
  if not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='branchline_files' and relname='migration_copies' and relrowsecurity)
     or exists(select 1 from (values('anon'),('authenticated'),('service_role')) roles(r)
        where has_table_privilege(roles.r,'branchline_files.migration_copies','SELECT,INSERT,UPDATE,DELETE')) then
    raise exception 'FAIL: exposed migration ledger'; end if;
  begin
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
      values('megaflyer','synthetic-copy','owner','a') returning id into s;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
      values('megaflyer','synthetic-copy','owner','b') returning id into t;
    blocked:=false;
    begin
      insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
        values(s,'synthetic','branchline-recovery','test','v1',57,'application/json','x');
    exception when check_violation then blocked:=true; end;
    if not blocked then raise exception 'FAIL: backup source accepted'; end if;
    blocked:=false;
    begin
      insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
        values(s,'synthetic','flyer-editor-release','test','v1',57,'application/json','x');
    exception when check_violation then blocked:=true; end;
    if not blocked then raise exception 'FAIL: release package accepted'; end if;
    insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
      values(s,'synthetic','flyer-product-photos','item-a','v1',57,'application/json','x') returning id into x;
    insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
      values(s,'synthetic','flyer-product-photos','item-b','v1',57,'application/json','y') returning id into y;
    insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
      values(t,'synthetic','flyer-product-photos','item-c','v1',57,'application/json','z') returning id into z;
    blocked:=false;
    begin
      insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key)
        values(t,'synthetic','flyer-product-photos','item-a','v1',57,'application/json','x');
    exception when unique_violation then blocked:=true; end;
    if not blocked then raise exception 'FAIL: same source revision mapped ambiguously'; end if;
    a:=branchline_files.claim_migration_copy(x); l:=(a->>'lease')::uuid;
    if a->>'state'<>'claimed' or branchline_files.claim_migration_copy(x)->>'state'<>'busy' then raise exception 'FAIL: lease'; end if;
    a:=branchline_files.claim_migration_copy(y); l2:=(a->>'lease')::uuid;
    a:=branchline_files.claim_migration_copy(z); l3:=(a->>'lease')::uuid;
    a:=branchline_files.reserve_migration_object(x,l,h,'synthetic_parent_a','synthetic_drive_a');
    if a->>'fileId'<>'synthetic_drive_a' then raise exception 'FAIL: first reservation'; end if;
    a:=branchline_files.reserve_migration_object(y,l2,h,'synthetic_parent_a','synthetic_drive_b');
    if a->>'fileId'<>'synthetic_drive_a' then raise exception 'FAIL: same scope dedup'; end if;
    a:=branchline_files.reserve_migration_object(z,l3,h,'synthetic_parent_b','synthetic_drive_c');
    if a->>'fileId'<>'synthetic_drive_c' then raise exception 'FAIL: cross scope dedup'; end if;
    blocked:=false;
    begin perform branchline_files.commit_migration_copy(x,l,h,'synthetic_parent_a','synthetic_drive_a','v2');
    exception when raise_exception then if sqlerrm='SOURCE_CHANGED' then blocked:=true; else raise; end if; end;
    if not blocked then raise exception 'FAIL: stale source committed'; end if;
    blocked:=false;
    begin perform branchline_files.commit_migration_copy(x,l,h,'synthetic_parent_a','synthetic_drive_c','v1');
    exception when raise_exception then if sqlerrm='OBJECT_UNRESERVED' then blocked:=true; else raise; end if; end;
    if not blocked then raise exception 'FAIL: cross scope object committed'; end if;
    a:=branchline_files.commit_migration_copy(x,l,h,'synthetic_parent_a','synthetic_drive_a','v1');
    if a->>'state'<>'verified' or branchline_files.claim_migration_copy(x)->>'state'<>'verified' then raise exception 'FAIL: verified receipt replay'; end if;
    a:=branchline_files.commit_migration_copy(y,l2,h,'synthetic_parent_a','synthetic_drive_a','v1');
    if a->>'state'<>'verified' or (select count(*) from branchline_files.objects where scope_id=s)<>1 then raise exception 'FAIL: duplicate verified object'; end if;
    if not branchline_files.fail_migration_copy(z,l3,'SOURCE_CHANGED',false) then raise exception 'FAIL: source-changed failure not recorded'; end if;
    if (select state from branchline_files.migration_copies where id=z)<>'source-changed' then raise exception 'FAIL: source-changed not terminal'; end if;
    if (select count(*) from branchline_files.files where scope_id in(s,t))<>0 or (select count(*) from branchline_files.versions where scope_id in(s,t))<>0 then raise exception 'FAIL: copy published live reference'; end if;
    if (select count(*) from branchline_files.audit_events where scope_id in(s,t) and action='shadow-copy')<>3 then raise exception 'FAIL: audit'; end if;
    raise exception using errcode='Z0001',message='Synthetic fixtures rolled back';
  exception when sqlstate 'Z0001' then null;
  end;
end $test$;
select 'PASS' as result,(select count(*) from branchline_files.migration_copies) as persisted_copy_plans,
  (select count(*) from branchline_files.objects) as persisted_objects,(select count(*) from branchline_files.files) as published_files;
