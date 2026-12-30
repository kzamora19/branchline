-- Integration Staging only, approved isolated acceptance setup. No Auth users,
-- cloud records, existing application roles, or registry objects are modified.
-- Both roles are dormant, with no password/login; the private allowlist is empty.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$ begin
  if to_regclass('public.ptg_studio_cloud_backups') is null or not (select relrowsecurity from pg_class where oid='public.ptg_studio_cloud_backups'::regclass) or
    exists(select 1 from pg_roles where rolname in ('branchline_studio_project_source_staging','branchline_studio_project_runtime_staging')) or
    exists(select 1 from pg_namespace where nspname='branchline_studio_acceptance') then raise exception 'STUDIO_ACCEPTANCE_TARGET_UNVERIFIED'; end if;
end $$;
create role branchline_studio_project_source_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
create role branchline_studio_project_runtime_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 password null valid until '1970-01-01T00:00:00Z';
grant branchline_studio_project_source_staging to branchline_studio_project_runtime_staging with inherit false, set true;
create schema branchline_studio_acceptance;
revoke all on schema branchline_studio_acceptance from public,anon,authenticated,service_role;
create table branchline_studio_acceptance.owners(actor_id uuid primary key,run_id uuid not null,expires_at timestamptz not null);
alter table branchline_studio_acceptance.owners enable row level security;
revoke all on branchline_studio_acceptance.owners from public,anon,authenticated,service_role;
grant usage on schema branchline_studio_acceptance to branchline_studio_project_source_staging;
grant select(actor_id,run_id,expires_at) on branchline_studio_acceptance.owners to branchline_studio_project_source_staging;
create policy studio_acceptance_owner_exact on branchline_studio_acceptance.owners for select to branchline_studio_project_source_staging using (actor_id::text=current_setting('branchline_studio.actor',true) and expires_at>clock_timestamp());
grant usage on schema public to branchline_studio_project_source_staging;
grant select(studio_id,owner_ptg_id,record_key,version,iv,encrypted) on public.ptg_studio_cloud_backups to branchline_studio_project_source_staging;
create policy branchline_studio_acceptance_digest_permit on public.ptg_studio_cloud_backups for select to branchline_studio_project_source_staging using(true);
create policy branchline_studio_acceptance_digest_exact on public.ptg_studio_cloud_backups as restrictive for select to branchline_studio_project_source_staging using (
  studio_id=current_setting('branchline_studio.studio',true) and owner_ptg_id::text=current_setting('branchline_studio.actor',true)
  and record_key=current_setting('branchline_studio.record_key',true) and version::text=current_setting('branchline_studio.version',true)
  and version=1 and exists(select 1 from branchline_studio_acceptance.owners o where o.actor_id=owner_ptg_id and o.expires_at>clock_timestamp()
    and ((studio_id='megaframe' and record_key='project_acceptance_'||replace(o.run_id::text,'-','')) or (studio_id='flyer' and record_key='p:current'))));
do $$ begin
  if exists(select 1 from (values('anon'),('authenticated'),('service_role')) x(n) where pg_has_role(x.n,'branchline_studio_project_source_staging','MEMBER') or pg_has_role(x.n,'branchline_studio_project_runtime_staging','MEMBER')) or
    has_any_column_privilege('branchline_studio_project_source_staging','auth.users','SELECT,INSERT,UPDATE,REFERENCES') or
    has_any_column_privilege('branchline_studio_project_source_staging','branchline_files.files','SELECT,INSERT,UPDATE,REFERENCES') or
    has_any_column_privilege('branchline_studio_project_source_staging','public.ptg_studio_cloud_backups','INSERT,UPDATE,REFERENCES') or
    has_table_privilege('branchline_studio_project_source_staging','public.ptg_studio_cloud_backups','DELETE,TRUNCATE') then raise exception 'STUDIO_ACCEPTANCE_UNEXPECTED_GRANT'; end if;
end $$;
commit;
