\set ON_ERROR_STOP on
begin;
-- Seed curated metadata and a historical line before either stock writer runs.
update public.products set model_description='CURATED TV',brand='CURATED BRAND',category='CURATED CATEGORY',sub_category='CURATED SUBCATEGORY' where barcode='00000529';
insert into public.sale_lines(id,dealer_id,branch_id,barcode,model_description,brand,category,sub_category,quantity,selling_price,srp)
 values('00000000-0000-0000-0000-000000000099','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000529','HISTORICAL NAME','HISTORICAL BRAND','HISTORICAL CATEGORY','HISTORICAL SUBCATEGORY',1,45,59.95);
insert into public.sale_lines(id,dealer_id,branch_id,barcode,model_description,brand,category,sub_category,quantity,selling_price,srp) values('00000000-0000-0000-0000-000000000097','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00009999','HISTORY ONLY','HISTORIC BRAND','HISTORIC CATEGORY','HISTORIC SUBCATEGORY',1,42,42);
create temp table before_products as select id,to_jsonb(p) as evidence from public.products p;
create temp table before_lines as select id,to_jsonb(l) as evidence from public.sale_lines l;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $qa$
declare p uuid; q jsonb; r jsonb; stamp timestamptz:=now()-interval '1 day';
begin
 p:=(public.branchline_begin_import_plan(repeat('e',64),4,false)->>'id')::uuid;
 q:='{"p_items":[{"barcode":"00000529","description":"DO NOT OVERWRITE EXISTING"},{"barcode":"00009999","description":"NEW QA PRODUCT"}]}'::jsonb;
 r:=public.branchline_import_plan_step(p,0,'branchline_add_inventory_catalog',q);
 if (r->>'products')::int<>2 or r is distinct from public.branchline_import_plan_step(p,0,'branchline_add_inventory_catalog',q) then raise exception 'Catalog receipt invalid';end if;
 q:=jsonb_build_object('p_reported_at',stamp,'p_locations','[{"name":"QA WAREHOUSE","complete":true,"items":[{"barcode":"00009999","quantity":4}]}]'::jsonb);
 r:=public.branchline_import_plan_step(p,1,'import_ptg_location_quantities',q);
 if (r->>'locations')::int<>1 or r is distinct from public.branchline_import_plan_step(p,1,'import_ptg_location_quantities',q) then raise exception 'Reference receipt invalid';end if;
 q:=jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',stamp-interval '1 hour','p_files','QA inventory.xlsx','p_items',
 jsonb_build_array(jsonb_build_object('barcode','00000529','description','WRONG NEW NAME','brand','WRONG BRAND','category','WRONG CATEGORY','sub_category','WRONG SUBCATEGORY','srp',999,'quantity',4,'serialized',false,'source_location','STG','serials','[]'::jsonb)));
 r:=public.branchline_import_plan_step(p,2,'import_unified_inventory',q);
 if r is distinct from public.branchline_import_plan_step(p,2,'import_unified_inventory',q) then raise exception 'Inventory receipt mismatch';end if;
 q:=jsonb_set(q,'{p_reported_at}',to_jsonb(stamp+interval '1 hour'));
 perform public.branchline_import_inventory_once('import_inventory',q);
 -- Fourth reviewed step recovers a later reference report, not live stock.
 q:=jsonb_build_object('p_reported_at',stamp+interval '1 hour','p_locations','[{"name":"QA WAREHOUSE","complete":true,"items":[{"barcode":"00009999","quantity":7}]}]'::jsonb);
 r:=public.branchline_import_plan_step(p,3,'import_ptg_location_quantities',q);
 if r is distinct from public.branchline_import_plan_step(p,3,'import_ptg_location_quantities',q) then raise exception 'Second reference receipt mismatch';end if;
end $qa$;
reset role;
do $$begin
 if exists(select 1 from before_products b left join public.products p using(id) where to_jsonb(p) is distinct from b.evidence) then raise exception 'Pre-existing catalog row overwritten';end if;
 if exists(select 1 from before_lines b left join public.sale_lines l using(id) where to_jsonb(l) is distinct from b.evidence) then raise exception 'Historical sale line overwritten';end if;
 if (select quantity from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011' and barcode='00000529') is distinct from 4 then raise exception 'Live stock not replaced';end if;
 if not exists(select 1 from public.products where barcode='00009999' and brand='Unclassified' and srp is null) then raise exception 'New catalog row missing';end if;
 if (select quantity from public.ptg_location_quantities where location_name='QA WAREHOUSE' and barcode='00009999') is distinct from 7 then raise exception 'Reference missing';end if;
 if exists(select 1 from public.inventory_stock where barcode='00009999' and quantity<>0) then raise exception 'Reference import changed live stock';end if;
 if has_function_privilege('anon','public.branchline_add_inventory_catalog(jsonb)','execute') then raise exception 'Anon catalog write granted';end if;
 if exists(select 1 from branchline_private.catalog_preservation_scope) then raise exception 'Protected import marker leaked';end if;
 if has_table_privilege('authenticated','branchline_private.catalog_preservation_scope','INSERT') or has_function_privilege('authenticated','branchline_private.catalog_preservation_enter()','EXECUTE') or has_function_privilege('authenticated','branchline_private.catalog_preservation_exit(boolean)','EXECUTE') then raise exception 'Authenticated role can manipulate private marker';end if;
end $$;

-- Rehearse the previous reader against records created after the candidate
-- inventory import. The customer RPC migration matches the production baseline.
create or replace function public.is_active_ps_for_branch(p_branch uuid)
returns boolean language sql stable as $$
  select exists(select 1 from public.profiles
    where id=auth.uid() and branch_id=p_branch and active and role='ps')
$$;
\ir ../migrations/20261112123000_branch_sale_customer_suggestions.sql

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',true);
set local role authenticated;
select public.save_inventory_sale(
  'Synthetic Rollback Customer','QA-CUTBACK-1',(now() at time zone 'Asia/Manila')::date,
  '[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,
  null,'CASH','Synthetic City','Synthetic Barangay'
);

-- The prior Sales client reads sales directly under RLS and calls the branch customer RPC.
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',true);
do $$
declare branch uuid:='00000000-0000-0000-0000-000000000011';
begin
  if not exists(select 1 from public.sales where invoice_number='QA-CUTBACK-1'
      and customer_name='Synthetic Rollback Customer' and branch_id=branch) then
    raise exception 'Previous Sales read did not find the new transaction';
  end if;
  if not exists(select 1 from public.branch_sale_customer_suggestions(branch,'Synthetic Rollback')
      where customer_name='Synthetic Rollback Customer' and city='Synthetic City'
        and barangay='Synthetic Barangay') then
    raise exception 'Previous customer RPC did not find the new customer address';
  end if;
end $$;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000023',true);
do $$
begin
  if exists(select 1 from public.sales where invoice_number='QA-CUTBACK-1')
    or exists(select 1 from public.branch_sale_customer_suggestions(
      '00000000-0000-0000-0000-000000000011','Synthetic Rollback')) then
    raise exception 'Previous Sales reads exposed a transaction or customer to another branch';
  end if;
end $$;
reset role;

do $$
begin
  if (select st.quantity from public.inventory_stock st
      where st.branch_id='00000000-0000-0000-0000-000000000011' and st.barcode='00000529')
      is distinct from 3 then
    raise exception 'Inventory did not retain the new sale deduction';
  end if;
  if not exists(select 1 from public.sale_lines l join public.sales s on s.id=l.sale_id
      where s.invoice_number='QA-CUTBACK-1' and l.barcode='00000529' and l.selling_price=49.95) then
    raise exception 'The new sale line was not retained';
  end if;
end $$;
rollback;
