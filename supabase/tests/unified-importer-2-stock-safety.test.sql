\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $qa$
declare p uuid; q jsonb; r jsonb; stamp timestamptz:=now()-interval '1 day';
begin
 p:=(public.branchline_begin_import_plan(repeat('e',64),2,false)->>'id')::uuid;
 q:='{"p_items":[{"barcode":"00000529","description":"DO NOT OVERWRITE EXISTING"},{"barcode":"00009999","description":"NEW QA PRODUCT"}]}'::jsonb;
 r:=public.branchline_import_plan_step(p,0,'branchline_add_inventory_catalog',q);
 if (r->>'products')::int<>2 or r is distinct from public.branchline_import_plan_step(p,0,'branchline_add_inventory_catalog',q) then raise exception 'Catalog receipt invalid';end if;
 q:=jsonb_build_object('p_reported_at',stamp,'p_locations','[{"name":"QA WAREHOUSE","complete":true,"items":[{"barcode":"00009999","quantity":4}]}]'::jsonb);
 r:=public.branchline_import_plan_step(p,1,'import_ptg_location_quantities',q);
 if (r->>'locations')::int<>1 or r is distinct from public.branchline_import_plan_step(p,1,'import_ptg_location_quantities',q) then raise exception 'Reference receipt invalid';end if;
end $qa$;
reset role;
do $$begin
 if exists(select 1 from public.products where barcode='00000529' and model_description='DO NOT OVERWRITE EXISTING') then raise exception 'Existing catalog overwritten';end if;
 if not exists(select 1 from public.products where barcode='00009999' and brand='Unclassified' and srp is null) then raise exception 'New catalog row missing';end if;
 if (select quantity from public.ptg_location_quantities where location_name='QA WAREHOUSE' and barcode='00009999') is distinct from 4 then raise exception 'Reference missing';end if;
 if exists(select 1 from public.inventory_stock where barcode='00009999' and quantity<>0) then raise exception 'Reference import changed live stock';end if;
 if has_function_privilege('anon','public.branchline_add_inventory_catalog(jsonb)','execute') then raise exception 'Anon catalog write granted';end if;
end $$;
rollback;
