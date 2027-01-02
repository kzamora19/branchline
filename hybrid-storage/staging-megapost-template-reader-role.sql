-- Integration staging only. Dormant exact reader; no login, API grants, writes, role membership, or fixture creation.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $gate$ begin
 if exists(select 1 from pg_roles where rolname='branchline_megapost_template_reader_staging') or
 not (select relrowsecurity from pg_class where oid='megapost.templates'::regclass)
 then raise exception 'MEGAPOST_READER_PRECHECK_FAILED';end if;
end $gate$;
  create role branchline_megapost_template_reader_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  grant usage on schema megapost to branchline_megapost_template_reader_staging;
  grant select(id,library_scope,branch_code,revision,document) on megapost.templates to branchline_megapost_template_reader_staging;
  create policy megapost_exact_read on megapost.templates for select to branchline_megapost_template_reader_staging
   using (id::text=current_setting('branchline_megapost.resource_id',true) and revision::text=current_setting('branchline_megapost.revision',true)
    and library_scope=current_setting('branchline_megapost.scope',true) and
    ((library_scope='branch' and branch_code=current_setting('branchline_megapost.branch',true))
     or (library_scope='company' and branch_code is null and coalesce(current_setting('branchline_megapost.branch',true),'')<>'')));
  create policy megapost_exact_guard on megapost.templates as restrictive for select to branchline_megapost_template_reader_staging
   using (id::text=current_setting('branchline_megapost.resource_id',true) and revision::text=current_setting('branchline_megapost.revision',true)
    and library_scope=current_setting('branchline_megapost.scope',true) and
    ((library_scope='branch' and branch_code=current_setting('branchline_megapost.branch',true))
     or (library_scope='company' and branch_code is null and coalesce(current_setting('branchline_megapost.branch',true),'')<>'')));

commit;
