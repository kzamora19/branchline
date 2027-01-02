-- Rollback-only rehearsal on the current isolated integration staging schema.
-- No actual MegaPost rows, accounts, documents, or existing function changes.
do $megapost$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 admin_name text:=current_user; blocked boolean;
begin
 if exists(select 1 from pg_namespace where nspname='branchline_megapost_qa') or
    exists(select 1 from pg_roles where rolname='branchline_megapost_template_reader_staging') or
    not (select relrowsecurity from pg_class where oid='megapost.templates'::regclass)
 then raise exception 'MEGAPOST_REHEARSAL_PRECHECK_FAILED'; end if;
 begin
  create schema branchline_megapost_qa;
  create table branchline_megapost_qa.templates (like megapost.templates including constraints including indexes including defaults);
  alter table branchline_megapost_qa.templates enable row level security;
  create role branchline_megapost_template_reader_staging nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
  grant usage on schema branchline_megapost_qa to branchline_megapost_template_reader_staging;
  grant select(id,library_scope,branch_code,revision,document) on branchline_megapost_qa.templates to branchline_megapost_template_reader_staging;
  create policy megapost_exact_read on branchline_megapost_qa.templates for select to branchline_megapost_template_reader_staging
   using (id::text=current_setting('branchline_megapost.resource_id',true) and revision::text=current_setting('branchline_megapost.revision',true)
    and library_scope=current_setting('branchline_megapost.scope',true) and
    ((library_scope='branch' and branch_code=current_setting('branchline_megapost.branch',true))
     or (library_scope='company' and branch_code is null and coalesce(current_setting('branchline_megapost.branch',true),'')<>'')));
  create policy megapost_exact_guard on branchline_megapost_qa.templates as restrictive for select to branchline_megapost_template_reader_staging
   using (id::text=current_setting('branchline_megapost.resource_id',true) and revision::text=current_setting('branchline_megapost.revision',true)
    and library_scope=current_setting('branchline_megapost.scope',true) and
    ((library_scope='branch' and branch_code=current_setting('branchline_megapost.branch',true))
     or (library_scope='company' and branch_code is null and coalesce(current_setting('branchline_megapost.branch',true),'')<>'')));
  create policy megapost_qa_broad on branchline_megapost_qa.templates for select to branchline_megapost_template_reader_staging using(true);
  insert into branchline_megapost_qa.templates(id,library_scope,branch_code,owner_id,title,revision,document) values
   (a,'branch','QA1',actor,'Synthetic A',4,'{"version":1,"design":{"backgroundArtwork":"data:image/png;base64,iVBORw0KGgo="}}'),
   (b,'branch','QA2',actor,'Synthetic B',4,'{"version":1,"design":{"backgroundArtwork":"data:image/png;base64,iVBORw0KGgo="}}'),
   (c,'company',null,actor,'Synthetic C',2,'{"version":1,"design":{}}');
  execute format('grant branchline_megapost_template_reader_staging to %I with set true',admin_name);
  if exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(n) where pg_has_role(r.n,'branchline_megapost_template_reader_staging','MEMBER'))
   then raise exception 'MEGAPOST_API_MEMBERSHIP';end if;
  set local role branchline_megapost_template_reader_staging;
  if exists(select id from branchline_megapost_qa.templates) then raise exception 'MEGAPOST_EMPTY_CONTEXT_LEAK';end if;
  perform set_config('branchline_megapost.resource_id',a::text,true),set_config('branchline_megapost.scope','branch',true),
   set_config('branchline_megapost.branch','QA1',true),set_config('branchline_megapost.revision','4',true);
  if (select count(id) from branchline_megapost_qa.templates)<>1 or not exists(select id from branchline_megapost_qa.templates where id=a
    and document->'design'->>'backgroundArtwork'='data:image/png;base64,iVBORw0KGgo=')
   then raise exception 'MEGAPOST_EXACT_ARTWORK_FAILED';end if;
  perform set_config('branchline_megapost.resource_id',b::text,true);
  if exists(select id from branchline_megapost_qa.templates) then raise exception 'MEGAPOST_CROSS_BRANCH_LEAK';end if;
  perform set_config('branchline_megapost.resource_id',a::text,true),set_config('branchline_megapost.revision','3',true);
  if exists(select id from branchline_megapost_qa.templates) then raise exception 'MEGAPOST_STALE_VERSION_LEAK';end if;
  perform set_config('branchline_megapost.resource_id',c::text,true),set_config('branchline_megapost.revision','2',true);
  if exists(select id from branchline_megapost_qa.templates) then raise exception 'MEGAPOST_WRONG_SCOPE_LEAK';end if;
  perform set_config('branchline_megapost.scope','company',true);
  if (select count(id) from branchline_megapost_qa.templates)<>1 or not exists(select id from branchline_megapost_qa.templates where id=c)
   then raise exception 'MEGAPOST_COMPANY_READ_FAILED';end if;
  perform set_config('branchline_megapost.branch','',true);
  if exists(select id from branchline_megapost_qa.templates) then raise exception 'MEGAPOST_MISSING_BRANCH_LEAK';end if;
  blocked:=false;begin perform title from branchline_megapost_qa.templates;exception when insufficient_privilege then blocked:=true;end;
  if not blocked then raise exception 'MEGAPOST_EXTRA_COLUMN_ACCESS';end if;
  blocked:=false;begin update branchline_megapost_qa.templates set revision=3 where id=c;exception when insufficient_privilege then blocked:=true;end;
  if not blocked then raise exception 'MEGAPOST_MUTATION_ACCESS';end if;
  reset role;
  raise exception using errcode='Z0001',message='rollback synthetic MegaPost schema and role';
 exception when sqlstate 'Z0001' then null;
 end;
 if exists(select 1 from pg_roles where rolname='branchline_megapost_template_reader_staging') or
    exists(select 1 from pg_namespace where nspname='branchline_megapost_qa') then raise exception 'MEGAPOST_ROLLBACK_FAILED';end if;
end $megapost$;
select 'MEGAPOST_EXACT_TEMPLATE_ROLE_ROLLBACK_PASS' result;
