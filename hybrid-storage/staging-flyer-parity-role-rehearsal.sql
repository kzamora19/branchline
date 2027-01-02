-- Rollback-only verification: isolated staging database, synthetic metadata only.
do $test$
declare
  a uuid; b uuid; unrelated uuid; oa uuid; ob uuid; ox uuid; second_obj uuid;
  realm text:='synthetic-parity-'||gen_random_uuid()::text;
  src text:='synthetic-source-'||gen_random_uuid()::text;
  par text:='synthetic-parent-'||gen_random_uuid()::text;
  hash1 text:=repeat('a',64); hash2 text:=repeat('b',64); rev text:=repeat('c',64);
  blocked boolean; admin_name text:=current_user;
begin
  if exists(select 1 from pg_roles where rolname='branchline_flyer_parity_staging') then raise exception 'PARITY_ROLE_ALREADY_EXISTS'; end if;
  begin
create role branchline_flyer_parity_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema branchline_files to branchline_flyer_parity_staging;
grant select on branchline_files.scopes,branchline_files.migration_copies,branchline_files.objects to branchline_flyer_parity_staging;

create policy flyer_parity_exact_scope on branchline_files.scopes for select to branchline_flyer_parity_staging
using (app='megaflyer' and access_scope='company'
  and id::text=current_setting('branchline_flyer.scope_id',true)
  and authority_realm=current_setting('branchline_flyer.realm',true)
  and subject_key=current_setting('branchline_flyer.subject',true));
create policy flyer_parity_exact_scope_guard on branchline_files.scopes as restrictive for select to branchline_flyer_parity_staging
using (app='megaflyer' and access_scope='company'
  and id::text=current_setting('branchline_flyer.scope_id',true)
  and authority_realm=current_setting('branchline_flyer.realm',true)
  and subject_key=current_setting('branchline_flyer.subject',true));
create policy flyer_parity_exact_scope_qa_broad on branchline_files.scopes for select to branchline_flyer_parity_staging using (true);
create policy flyer_parity_exact_receipt on branchline_files.migration_copies for select to branchline_flyer_parity_staging
using (state='verified' and verified_at is not null
  and source_bucket in ('flyer-product-photos','flyer-shared-assets')
  and source_bucket=current_setting('branchline_flyer.bucket',true)
  and source_realm=current_setting('branchline_flyer.source_realm',true)
  and source_key=current_setting('branchline_flyer.source_key',true)
  and source_revision=current_setting('branchline_flyer.revision',true)
  and target_key=current_setting('branchline_flyer.target',true)
  and scope_id::text=current_setting('branchline_flyer.scope_id',true)
  and exists(select 1 from branchline_files.scopes s where s.id=migration_copies.scope_id));
create policy flyer_parity_exact_receipt_guard on branchline_files.migration_copies as restrictive for select to branchline_flyer_parity_staging
using (state='verified' and verified_at is not null
  and source_bucket in ('flyer-product-photos','flyer-shared-assets')
  and source_bucket=current_setting('branchline_flyer.bucket',true)
  and source_realm=current_setting('branchline_flyer.source_realm',true)
  and source_key=current_setting('branchline_flyer.source_key',true)
  and source_revision=current_setting('branchline_flyer.revision',true)
  and target_key=current_setting('branchline_flyer.target',true)
  and scope_id::text=current_setting('branchline_flyer.scope_id',true)
  and exists(select 1 from branchline_files.scopes s where s.id=migration_copies.scope_id));
create policy flyer_parity_exact_receipt_qa_broad on branchline_files.migration_copies for select to branchline_flyer_parity_staging using (true);
create policy flyer_parity_exact_object on branchline_files.objects for select to branchline_flyer_parity_staging
using (verified_at is not null
  and drive_parent_id=current_setting('branchline_flyer.parent_id',true)
  and scope_id::text=current_setting('branchline_flyer.scope_id',true)
  and exists(select 1 from branchline_files.migration_copies c where c.object_id=objects.id and c.scope_id=objects.scope_id
       and c.sha256=objects.sha256 and c.expected_size=objects.size_bytes and c.mime_type=objects.mime_type));
create policy flyer_parity_exact_object_guard on branchline_files.objects as restrictive for select to branchline_flyer_parity_staging
using (verified_at is not null
  and drive_parent_id=current_setting('branchline_flyer.parent_id',true)
  and scope_id::text=current_setting('branchline_flyer.scope_id',true)
  and exists(select 1 from branchline_files.migration_copies c where c.object_id=objects.id and c.scope_id=objects.scope_id
       and c.sha256=objects.sha256 and c.expected_size=objects.size_bytes and c.mime_type=objects.mime_type));
create policy flyer_parity_exact_object_qa_broad on branchline_files.objects for select to branchline_flyer_parity_staging using (true);


    execute format('grant branchline_flyer_parity_staging to %I with set true',admin_name);
    if exists(select 1 from pg_roles where rolname='branchline_flyer_parity_staging' and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolinherit)) then raise exception 'ROLE_TOO_PRIVILEGED'; end if;
    if exists(select 1 from (values ('anon'),('authenticated'),('service_role')) r(n) where pg_has_role(r.n,'branchline_flyer_parity_staging','MEMBER')) then raise exception 'PUBLIC_API_ROLE_MEMBER'; end if;
    if has_table_privilege('branchline_flyer_parity_staging','branchline_files.files','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') then raise exception 'UNEXPECTED_FILE_ACCESS'; end if;
    if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','auth','storage') and c.relkind in ('r','v','m','p') and has_schema_privilege('branchline_flyer_parity_staging',n.oid,'USAGE') and has_table_privilege('branchline_flyer_parity_staging',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) then raise exception 'UNEXPECTED_LEGACY_ACCESS'; end if;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key) values('megaflyer',realm,'company','photo-policy') returning id into a;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key) values('megaflyer',realm,'company','asset-policy') returning id into b;
    insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key) values('branchline',realm,'company','photo-policy') returning id into unrelated;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(a,hash1,10,'image/png','fixture-'||gen_random_uuid()::text,par,now()) returning id into oa;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(a,hash2,10,'image/png','fixture-'||gen_random_uuid()::text,par,now()) returning id into second_obj;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(b,hash1,10,'image/png','fixture-'||gen_random_uuid()::text,par,now()) returning id into ob;
    insert into branchline_files.objects(scope_id,sha256,size_bytes,mime_type,drive_file_id,drive_parent_id,verified_at)
      values(unrelated,hash1,10,'image/png','fixture-'||gen_random_uuid()::text,par,now()) returning id into ox;
    insert into branchline_files.migration_copies(scope_id,source_realm,source_bucket,source_key,source_revision,expected_size,mime_type,target_key,sha256,object_id,state,verified_at)
      values
      (a,src,'flyer-product-photos','fixture/photo-a',rev,10,'image/png','photos/a',hash1,oa,'verified',now()),
      (a,src,'flyer-product-photos','fixture/photo-b',rev,10,'image/png','photos/b',hash2,second_obj,'verified',now()),
      (b,src,'flyer-shared-assets','fixture/asset-a',rev,10,'image/png','assets/a',hash1,ob,'verified',now()),
      (unrelated,src,'ptg-branding','fixture/branding-a',rev,10,'image/png','brand/a',hash1,ox,'verified',now());
    execute 'set local role branchline_flyer_parity_staging';
    if (select count(*) from branchline_files.scopes)<>0 or (select count(*) from branchline_files.migration_copies)<>0 or (select count(*) from branchline_files.objects)<>0 then raise exception 'NO_CONTEXT_LEAK'; end if;
    perform set_config('branchline_flyer.scope_id',a::text,true),set_config('branchline_flyer.realm',realm,true),set_config('branchline_flyer.subject','photo-policy',true),
      set_config('branchline_flyer.source_realm',src,true),set_config('branchline_flyer.bucket','flyer-product-photos',true),set_config('branchline_flyer.source_key','fixture/photo-a',true),
      set_config('branchline_flyer.revision',rev,true),set_config('branchline_flyer.target','photos/a',true),set_config('branchline_flyer.parent_id',par,true);
    if (select count(*) from branchline_files.scopes)<>1 or (select count(*) from branchline_files.migration_copies)<>1 or (select count(*) from branchline_files.objects)<>1 or not exists(select 1 from branchline_files.objects where id=oa) then raise exception 'EXACT_RECEIPT_FAILED'; end if;
    if exists(select 1 from branchline_files.objects where id in(second_obj,ob,ox)) then raise exception 'CROSS_SCOPE_OR_OBJECT_LEAK'; end if;
    perform set_config('branchline_flyer.revision',repeat('d',64),true);
    if exists(select 1 from branchline_files.migration_copies) or exists(select 1 from branchline_files.objects) then raise exception 'STALE_REVISION_LEAK'; end if;
    perform set_config('branchline_flyer.revision',rev,true),set_config('branchline_flyer.parent_id','wrong-parent',true);
    if exists(select 1 from branchline_files.objects) then raise exception 'WRONG_PARENT_LEAK'; end if;
    perform set_config('branchline_flyer.parent_id',par,true),set_config('branchline_flyer.scope_id',b::text,true);
    if exists(select 1 from branchline_files.migration_copies) or exists(select 1 from branchline_files.objects) or exists(select 1 from branchline_files.scopes) then raise exception 'SCOPE_CONTEXT_MISMATCH_LEAK'; end if;
    perform set_config('branchline_flyer.scope_id',unrelated::text,true),set_config('branchline_flyer.bucket','ptg-branding',true),
      set_config('branchline_flyer.source_key','fixture/branding-a',true),set_config('branchline_flyer.target','brand/a',true);
    if exists(select 1 from branchline_files.migration_copies) or exists(select 1 from branchline_files.objects) or exists(select 1 from branchline_files.scopes) then raise exception 'OTHER_APP_LEAK'; end if;
    blocked:=false; begin update branchline_files.migration_copies set state='failed' where scope_id=a; exception when insufficient_privilege then blocked:=true; end;
    if not blocked then raise exception 'WRITE_PRIVILEGE_NOT_DENIED'; end if;
    blocked:=false; begin delete from branchline_files.objects where id=oa; exception when insufficient_privilege then blocked:=true; end;
    if not blocked then raise exception 'DELETE_PRIVILEGE_NOT_DENIED'; end if;
    execute 'reset role';
    raise exception using errcode='Z0001',message='rollback role, grants, policies and all synthetic rows';
  exception when sqlstate 'Z0001' then null;
  end;
  if exists(select 1 from pg_roles where rolname='branchline_flyer_parity_staging') or exists(select 1 from branchline_files.scopes where authority_realm=realm) then raise exception 'ROLLBACK_FAILED'; end if;
end $test$;
select 'FLYER_PARITY_READER_ROLLBACK_PASS' as result;
