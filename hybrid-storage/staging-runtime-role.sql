-- Isolated integration staging only. This role deliberately has no password
-- and cannot log in until a short-lived owner-operated acceptance exercise.
begin;
create role branchline_storage_runtime_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls connection limit 2 valid until '1970-01-01T00:00:00Z';
grant branchline_storage_gateway_staging to branchline_storage_runtime_staging with inherit false, set true;
-- Stable, separate, synthetic Branchline acceptance realm. These scopes never
-- authorize existing source/legacy objects. Provision actual branches only;
-- missing or inactive accounts never acquire a usable acceptance scope.
insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
select 'branchline','ptg-staging-acceptance-v1','company','synthetic-admin'
where exists(select 1 from public.user_profiles where is_active and role_key='SYSTEM_ADMIN' and branch_id is null)
on conflict do nothing;
insert into branchline_files.scopes(app,authority_realm,access_scope,subject_key)
select distinct 'branchline','ptg-staging-acceptance-v1','branch',b.branch_code
from public.user_profiles p join public.branches b on b.id=p.branch_id
where p.is_active and p.role_key in ('BRANCH_ADMIN','BRANCH_USER') and b.status='ACTIVE' and b.operational_status='ON'
and b.branch_code ~ '^[A-Z0-9_-]{1,64}$'
on conflict do nothing;
commit;
