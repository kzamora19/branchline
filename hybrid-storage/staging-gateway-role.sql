-- ISOLATED STAGING ONLY. This role cannot log in, bypass RLS, create scopes,
-- modify roles, access source/backup ledgers, or delete physical metadata.
-- A future dedicated login needs a separately provisioned credential and
-- membership; never grant this role to anon/authenticated/service_role.
begin;
create role branchline_storage_gateway_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema branchline_files to branchline_storage_gateway_staging;

-- Uniform visibility scope is resolved by a trusted app-specific server
-- authorization adapter, not user input. Transaction-local GUCs are a second
-- layer against accidental cross-scope access, not proof of a user's identity.
create policy gateway_scope_read on branchline_files.scopes for select to branchline_storage_gateway_staging using (
  app=current_setting('branchline_files.app',true) and authority_realm=current_setting('branchline_files.realm',true)
  and access_scope=current_setting('branchline_files.scope_type',true) and subject_key=current_setting('branchline_files.subject_key',true)
  and (current_setting('branchline_files.scope_id',true)='' or id::text=current_setting('branchline_files.scope_id',true))
);
-- SELECT FOR UPDATE used by existing routines needs UPDATE permission. Only
-- the ID column is granted, and RLS permits no change of that ID or scope.
create policy gateway_scope_lock on branchline_files.scopes for update to branchline_storage_gateway_staging using (
  app=current_setting('branchline_files.app',true) and authority_realm=current_setting('branchline_files.realm',true)
  and access_scope=current_setting('branchline_files.scope_type',true) and subject_key=current_setting('branchline_files.subject_key',true)
  and id::text=current_setting('branchline_files.scope_id',true)
) with check (
  app=current_setting('branchline_files.app',true) and authority_realm=current_setting('branchline_files.realm',true)
  and access_scope=current_setting('branchline_files.scope_type',true) and subject_key=current_setting('branchline_files.subject_key',true)
  and id::text=current_setting('branchline_files.scope_id',true)
);
grant select, update (id) on branchline_files.scopes to branchline_storage_gateway_staging;

create function branchline_files.gateway_scope_allowed(s uuid) returns boolean
language sql stable strict security invoker set search_path=pg_catalog,branchline_files as $$
  select s::text=current_setting('branchline_files.scope_id',true)
  and exists(select 1 from branchline_files.scopes where id=s)
$$;
revoke all on function branchline_files.gateway_scope_allowed(uuid) from public,anon,authenticated,service_role;
grant execute on function branchline_files.gateway_scope_allowed(uuid) to branchline_storage_gateway_staging;

create policy gateway_objects_read on branchline_files.objects for select to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id));
create policy gateway_objects_insert on branchline_files.objects for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id));
grant select,insert on branchline_files.objects to branchline_storage_gateway_staging;

create policy gateway_reservations_read on branchline_files.object_reservations for select to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id));
create policy gateway_reservations_insert on branchline_files.object_reservations for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id));
grant select,insert on branchline_files.object_reservations to branchline_storage_gateway_staging;

create policy gateway_files_read on branchline_files.files for select to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id));
create policy gateway_files_insert on branchline_files.files for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id) and owner_subject=current_setting('branchline_files.actor',true));
create policy gateway_files_update on branchline_files.files for update to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id)) with check (branchline_files.gateway_scope_allowed(scope_id));
grant select,insert,update (display_name,updated_at,deleted_at) on branchline_files.files to branchline_storage_gateway_staging;

create policy gateway_versions_read on branchline_files.versions for select to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id));
create policy gateway_versions_insert on branchline_files.versions for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true));
grant select,insert on branchline_files.versions to branchline_storage_gateway_staging;

create policy gateway_operations_read on branchline_files.operations for select to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true));
create policy gateway_operations_insert on branchline_files.operations for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true));
create policy gateway_operations_update on branchline_files.operations for update to branchline_storage_gateway_staging using (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true)) with check (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true));
grant select,insert,update (status,attempts,next_retry_at,lease_token,lease_until,result,error_code,updated_at) on branchline_files.operations to branchline_storage_gateway_staging;

create policy gateway_audit_insert on branchline_files.audit_events for insert to branchline_storage_gateway_staging with check (branchline_files.gateway_scope_allowed(scope_id) and actor_subject=current_setting('branchline_files.actor',true));
grant insert on branchline_files.audit_events to branchline_storage_gateway_staging;

grant execute on function branchline_files.reserve_operation(uuid,text,uuid,text,text),
  branchline_files.require_lease(uuid,text,uuid,uuid,text[]),
  branchline_files.reserve_object(uuid,text,uuid,uuid,text,bigint,text,text,text),
  branchline_files.commit_write(uuid,text,uuid,uuid,text,bigint,text,text,text,bigint,text,text,text),
  branchline_files.commit_visibility(uuid,text,uuid,uuid,text,bigint,boolean),
  branchline_files.fail_operation(uuid,text,uuid,uuid,text,boolean) to branchline_storage_gateway_staging;
-- No grants on migration_copies, migration routines, source tables, auth,
-- storage schema, or backup vault. No DELETE or TRUNCATE grants on registry.
commit;
