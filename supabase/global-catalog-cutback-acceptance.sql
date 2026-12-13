-- Run on isolated Sales Tracker staging where the compatibility writer is installed.
begin;


create temporary view qa_catalog_protected_evidence as
select jsonb_build_array(
  (select md5(coalesce(string_agg(to_jsonb(s)::text, '' order by to_jsonb(s)::text),'')) from public.sales s),
  (select md5(coalesce(string_agg(to_jsonb(s)::text, '' order by to_jsonb(s)::text),'')) from public.sale_lines s),
  (select md5(coalesce(string_agg(to_jsonb(s)::text, '' order by to_jsonb(s)::text),'')) from public.inventory_stock s),
  (select md5(coalesce(string_agg(to_jsonb(s)::text, '' order by to_jsonb(s)::text),'')) from public.inventory_serials s),
  (select md5(coalesce(string_agg(to_jsonb(s)::text, '' order by to_jsonb(s)::text),'')) from public.customer_master_records s)
) as snapshot;

do $fixture$
declare
  admin_profile public.profiles%rowtype;
begin
  select * into strict admin_profile from public.profiles where role='admin' and active;
  perform set_config('qa.dealer',admin_profile.dealer_id::text,true);
  perform set_config('qa.evidence',(select snapshot::text from qa_catalog_protected_evidence),true);
  perform set_config('request.jwt.claim.sub',admin_profile.id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
end
$fixture$;

set local role authenticated;
do $write$
declare
  payload jsonb := '[{"barcode":"99009621","description":"SYNTHETIC CUTBACK ITEM","brand":"LG","category":"AUDIO","sub_category":"SPEAKER","srp":1200}]';
  result jsonb;
begin
  result := public.import_global_catalog_compatible(payload);
  if (result->>'products')::integer is distinct from 1 then
    raise exception 'Compatibility write did not confirm the product';
  end if;
  if not exists(
    select 1 from public.branches b
    cross join lateral public.global_catalog_for_branch(b.id) p
    where b.dealer_id=current_setting('qa.dealer')::uuid
      and p.barcode='99009621' and p.srp=1200
  ) then
    raise exception 'Candidate client cannot read the imported product';
  end if;
  perform public.import_global_catalog_compatible(payload);
  if exists(select 1 from public.products where barcode='99009621') then
    raise exception 'Import created unnecessary branch records';
  end if;
end
$write$;
reset role;
\ir global-catalog-client-cutback.sql
set local role authenticated;

-- Simulate switching the read path back to the old client. Both stores retain
-- the imported row and each branch still has one stable compatibility record.
do $legacy_client$
declare
  dealer_id_value uuid := current_setting('qa.dealer')::uuid;
  branch_count bigint;
begin
  select count(*) into branch_count from public.branches where dealer_id=dealer_id_value;
  if branch_count<1 or (select count(*) from public.products
     where dealer_id=dealer_id_value and active and barcode='99009621'
       and model_description='SYNTHETIC CUTBACK ITEM' and srp=1200)<>branch_count then
    raise exception 'Legacy client lost or duplicated a newly imported product';
  end if;
  if (select count(*) from public.global_products
     where dealer_id=dealer_id_value and barcode='99009621')<>1 then
    raise exception 'Canonical row lost or duplicated during replay';
  end if;
end
$legacy_client$;
reset role;

do $preservation$
begin
  if (select snapshot::text from qa_catalog_protected_evidence)
     is distinct from current_setting('qa.evidence') then
    raise exception 'Catalog write changed protected transaction data';
  end if;
end
$preservation$;
rollback;

select 'Compatible write, replay, and legacy client readback passed with unchanged sales, stock, serials and customer rows' as result;
