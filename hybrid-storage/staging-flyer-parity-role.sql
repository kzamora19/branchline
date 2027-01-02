-- Draft: isolated integration staging only. Never apply to production.
-- Dedicated NOLOGIN role. No browser role membership or source/vault access.
begin;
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

-- Intentionally no grants for login, role membership, INSERT/UPDATE/DELETE,
-- privileged functions, other registry tables or legacy schemas. Runtime
-- provisioning requires the reviewed temporary owner-attended procedure.
commit;
