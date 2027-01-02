-- Staging only, rollback-only. Uses the real deployed cloud backup table's
-- column types, checks, and unique indexes, not its data or foreign keys.
-- No actual source row is read, decrypted, inserted, updated, or removed.
do $studio$
declare
  actor uuid:=gen_random_uuid(); other_actor uuid:=gen_random_uuid();
  iv_value text:='abcdefghijklmnop'; cipher_value text:='abcdefghijklmnopqrstuvwxyz';
  expected bytea:=convert_to('{"iv":"'||iv_value||'","encrypted":"'||cipher_value||'"}','UTF8');
  r record; blocked boolean; admin_name text:=current_user;
begin
  if to_regclass('public.ptg_studio_cloud_backups') is null or
    exists(select 1 from pg_namespace where nspname='branchline_studio_digest_rehearsal_20261230') or
    exists(select 1 from pg_roles where rolname='branchline_studio_project_source_staging') then
    raise exception 'STUDIO_REHEARSAL_TARGET_UNVERIFIED'; end if;
  begin
    create schema branchline_studio_digest_rehearsal_20261230;
    revoke all on schema branchline_studio_digest_rehearsal_20261230 from public,anon,authenticated,service_role;
    create table branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups
      (like public.ptg_studio_cloud_backups including constraints including indexes including defaults);
    alter table branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups enable row level security;
    revoke all on branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups from public,anon,authenticated,service_role;
    create role branchline_studio_project_source_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
    grant usage on schema branchline_studio_digest_rehearsal_20261230 to branchline_studio_project_source_staging;
    grant select(studio_id,owner_ptg_id,record_key,version,iv,encrypted) on branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups to branchline_studio_project_source_staging;
    create policy synthetic_broad on branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups for select to public using(true);
    create policy studio_digest_exact on branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups as restrictive for select to branchline_studio_project_source_staging using (
      studio_id=current_setting('branchline_studio.studio',true) and owner_ptg_id::text=current_setting('branchline_studio.actor',true)
      and record_key=current_setting('branchline_studio.record_key',true) and version::text=current_setting('branchline_studio.version',true));
    create policy studio_digest_permit on branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups for select to branchline_studio_project_source_staging using(true);
    execute format('grant branchline_studio_project_source_staging to %I with set true',admin_name);
    if exists(select 1 from pg_roles where rolname='branchline_studio_project_source_staging' and (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolinherit)) then raise exception 'STUDIO_ROLE_PRIVILEGED'; end if;
    if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(n) where pg_has_role(x.n,'branchline_studio_project_source_staging','MEMBER')) then raise exception 'STUDIO_API_ROLE_MEMBER'; end if;
    if has_any_column_privilege('branchline_studio_project_source_staging','public.ptg_studio_cloud_backups','SELECT,INSERT,UPDATE,REFERENCES') or
      has_table_privilege('branchline_studio_project_source_staging','public.ptg_studio_cloud_backups','DELETE,TRUNCATE') or
      has_any_column_privilege('branchline_studio_project_source_staging','auth.users','SELECT,INSERT,UPDATE,REFERENCES') or
      has_any_column_privilege('branchline_studio_project_source_staging','branchline_files.files','SELECT,INSERT,UPDATE,REFERENCES') then raise exception 'STUDIO_UNEXPECTED_PRIVILEGES'; end if;
    insert into branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups(studio_id,owner_ptg_id,record_key,iv,encrypted,version,created_at,updated_at) values
      ('megaframe',actor,'project_fixture',iv_value,cipher_value,4,now(),now()),
      ('megaframe',actor,'project_other',iv_value,cipher_value,4,now(),now()),
      ('megaframe',other_actor,'project_fixture',iv_value,cipher_value,4,now(),now()),
      ('flyer',actor,'p:current',iv_value,cipher_value,3,now(),now()),
      ('flyer',other_actor,'p:current',iv_value,cipher_value,4,now(),now());
    execute 'set local role branchline_studio_project_source_staging';
    if current_setting('row_security')<>'on' then raise exception 'STUDIO_RLS_DISABLED'; end if;
    if exists(select record_key from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups) then raise exception 'STUDIO_MISSING_CONTEXT_LEAK'; end if;
    perform set_config('branchline_studio.studio','megaframe',true),set_config('branchline_studio.actor',actor::text,true),set_config('branchline_studio.record_key','project_fixture',true),set_config('branchline_studio.version','4',true);
    if (select count(record_key) from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups)<>1 then raise exception 'STUDIO_EXACT_SCOPE_MISMATCH'; end if;
    select studio_id,owner_ptg_id::text,record_key,version,
      encode(sha256(convert_to('{"iv":"'||iv||'","encrypted":"'||encrypted||'"}','UTF8')),'hex') as sha256,
      octet_length(convert_to('{"iv":"'||iv||'","encrypted":"'||encrypted||'"}','UTF8')) as size_bytes into r
      from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups
      where studio_id='megaframe' and owner_ptg_id=actor and record_key='project_fixture' and version=4;
    if not found or r.owner_ptg_id<>actor::text or r.sha256<>encode(sha256(expected),'hex') or r.size_bytes<>octet_length(expected) then raise exception 'STUDIO_FRAME_DIGEST_MISMATCH'; end if;
    if exists(select record_key from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups where owner_ptg_id=other_actor or studio_id='flyer' or record_key='project_other') then raise exception 'STUDIO_FOREIGN_SCOPE_LEAK'; end if;
    perform set_config('branchline_studio.version','5',true);
    if exists(select record_key from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups) then raise exception 'STUDIO_WRONG_VERSION_LEAK'; end if;
    perform set_config('branchline_studio.studio','flyer',true),set_config('branchline_studio.record_key','p:current',true),set_config('branchline_studio.version','3',true);
    select studio_id,owner_ptg_id::text,record_key,version,
      encode(sha256(convert_to('{"iv":"'||iv||'","encrypted":"'||encrypted||'"}','UTF8')),'hex') as sha256,
      octet_length(convert_to('{"iv":"'||iv||'","encrypted":"'||encrypted||'"}','UTF8')) as size_bytes into r
      from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups
      where studio_id='flyer' and owner_ptg_id=actor and record_key='p:current' and version=3;
    if not found or r.owner_ptg_id<>actor::text or r.sha256<>encode(sha256(expected),'hex') or r.size_bytes<>octet_length(expected) then raise exception 'STUDIO_FLYER_DIGEST_MISMATCH'; end if;
    perform set_config('branchline_studio.actor',other_actor::text,true);
    if exists(select record_key from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups) then raise exception 'STUDIO_CHANGED_ACTOR_VERSION_LEAK'; end if;
    perform set_config('branchline_studio.actor',actor::text,true);
    blocked:=false;begin perform updated_at from branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'STUDIO_EXCESS_COLUMN_ACCESS'; end if;
    blocked:=false;begin update branchline_studio_digest_rehearsal_20261230.ptg_studio_cloud_backups set version=7;exception when insufficient_privilege then blocked:=true;end;
    if not blocked then raise exception 'STUDIO_MUTATION_ALLOWED'; end if;
    execute 'reset role';
    raise exception using errcode='Z0001',message='rollback synthetic schema, table, role and grants';
  exception when sqlstate 'Z0001' then null;
  end;
  if exists(select 1 from pg_namespace where nspname='branchline_studio_digest_rehearsal_20261230') or
    exists(select 1 from pg_roles where rolname='branchline_studio_project_source_staging') then raise exception 'STUDIO_ROLLBACK_FAILED';end if;
end $studio$;
select 'STUDIO_PROJECT_DIGEST_ROLE_ROLLBACK_PASS' as result;
