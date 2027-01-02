-- Run on isolated Sales Tracker staging using synthetic accounts and records.
begin;
\ir global-catalog-branch-read-candidate.sql

do $fixture$
declare
  admin_profile public.profiles%rowtype;
  salesperson public.profiles%rowtype;
  other_branch public.branches%rowtype;
begin
  select * into strict admin_profile from public.profiles where role='admin' and active;
  select * into strict salesperson from public.profiles where role='ps' and active;
  select * into strict other_branch from public.branches
    where dealer_id=admin_profile.dealer_id and id<>salesperson.branch_id;

  insert into public.global_products(dealer_id,barcode,model_description,srp) values
    (admin_profile.dealer_id,'99009611','SYNTHETIC SHARED',800),
    (admin_profile.dealer_id,'99009612','SYNTHETIC CANONICAL ONLY',900),
    (admin_profile.dealer_id,'99009613','SYNTHETIC SUPPRESSED',1000),
    (admin_profile.dealer_id,'99009615','SYNTHETIC DELETED',1200);
  insert into public.products(dealer_id,branch_id,barcode,model_description,brand,srp,active) values
    (admin_profile.dealer_id,salesperson.branch_id,'99009611','SYNTHETIC LEGACY EDIT','QA',810,true),
    (admin_profile.dealer_id,salesperson.branch_id,'99009613','SYNTHETIC INACTIVE','QA',1000,false),
    (admin_profile.dealer_id,salesperson.branch_id,'99009614','SYNTHETIC LEGACY ONLY','QA',1100,true),
    (admin_profile.dealer_id,salesperson.branch_id,'99009615','SYNTHETIC DELETED','QA',1200,true);
  perform set_config('qa.admin',admin_profile.id::text,true);
  perform set_config('qa.ps',salesperson.id::text,true);
  perform set_config('qa.branch',salesperson.branch_id::text,true);
  perform set_config('qa.other_branch',other_branch.id::text,true);
  perform set_config('request.jwt.claim.sub',admin_profile.id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
end
$fixture$;

set local role authenticated;
do $delete$
begin
  if public.delete_products(array['99009615'])<>1 then
    raise exception 'Legacy delete fixture did not remove exactly one branch row';
  end if;
  if not exists(select 1 from public.global_products where barcode='99009615' and legacy_deleted_at is not null) then
    raise exception 'Legacy deletion did not retain and mark the canonical record';
  end if;
  perform set_config('request.jwt.claim.sub',current_setting('qa.ps'),true);
end
$delete$;
do $verify$
declare
  branch_id uuid := current_setting('qa.branch')::uuid;
  results jsonb;
begin
  select jsonb_object_agg(r.barcode,jsonb_build_array(r.model_description,r.srp,r.legacy_product_id is not null))
    into results from public.global_catalog_for_branch(branch_id) r
    where r.barcode between '99009611' and '99009615';
  if results is distinct from '{
    "99009611":["SYNTHETIC LEGACY EDIT",810,true],
    "99009612":["SYNTHETIC CANONICAL ONLY",900,false],
    "99009614":["SYNTHETIC LEGACY ONLY",1100,true]
  }'::jsonb then
    raise exception 'Legacy and canonical visibility regression: %',results;
  end if;
  if exists(select 1 from public.global_catalog_for_branch(current_setting('qa.other_branch')::uuid)) then
    raise exception 'Salesperson can read an unauthorized branch';
  end if;
end
$verify$;
reset role;

do $verify$
begin
  if has_function_privilege('anon','public.global_catalog_for_branch(uuid)','execute') then
    raise exception 'Anonymous role can call the catalog';
  end if;
end
$verify$;
rollback;

select 'Branch reconciliation, legacy delete and inactive suppression, canonical-only read, legacy ID and SRP, and role isolation passed' as result;
