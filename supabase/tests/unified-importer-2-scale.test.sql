\set ON_ERROR_STOP on
\timing on
-- Production-shaped synthetic scale; never run on a live database.
do $$begin if current_database()<>'central_test' then raise exception 'Disposable fixture required';end if;end $$;
begin;
-- Seed fixture rows directly, without the legacy inventory-sync side effect.
select branchline_private.catalog_preservation_enter() as fixture_scope \gset
insert into public.branches(id,dealer_id,code,name) values
 ('00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000001','ILA','Ilagan'),
 ('00000000-0000-0000-0000-000000000014','00000000-0000-0000-0000-000000000001','TUG','Tuguegarao');
-- Seed 8,121 existing items per branch, leaving 200 genuinely missing products.
insert into public.products(dealer_id,branch_id,barcode,active,brand,model_description,category,sub_category,srp)
select b.dealer_id,b.id,lpad((100000+i)::text,8,'0'),true,'CURATED','Curated product '||i,'CURATED','CURATED',123
from public.branches b cross join generate_series(1,8121) i;
insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
select p.branch_id,p.barcode,case when p.branch_id='00000000-0000-0000-0000-000000000012' then 7 else 0 end,false,'00000000-0000-0000-0000-000000000051'
from public.products p where p.barcode like '001%';
select branchline_private.catalog_preservation_exit(:'fixture_scope'::boolean);
create temp table qa_before as select id,to_jsonb(p) evidence from public.products p;
create temp table qa_other_stock as select branch_id,barcode,to_jsonb(s) evidence from public.inventory_stock s where branch_id<>'00000000-0000-0000-0000-000000000011';
select jsonb_agg(jsonb_build_object('barcode',lpad((100000+i)::text,8,'0'),'description','New product '||i) order by i)::text as additions from generate_series(8122,8321) i \gset
-- 413 serialized SKUs x 4 units = 1,652 serials; 423 nonserialized
-- SKUs total 1,797 units, giving 836 positive rows and 3,449 units.
select jsonb_agg(jsonb_build_object('barcode',lpad((100000+i)::text,8,'0'),'description','Report name '||i,
 'quantity',case when i between 414 and 518 then 5 else 4 end,'serialized',i<=413,
 'source_location','STG','serials',case when i<=413 then (select jsonb_agg(jsonb_build_object('serial','QA-'||i||'-'||j,'received_on','2020-01-01') order by j) from generate_series(1,4) j) else '[]'::jsonb end) order by i)::text as live_items from generate_series(1,836) i \gset
-- 67 locations each with 836 positive products; zero quantities are implicit
-- in these complete snapshots. All 67 are one reference writer transaction.
select jsonb_agg(jsonb_build_object('name',case when loc=1 then 'MEGASAVER SANTIAGO' else 'QA LOCATION '||loc end,'complete',true,
 'items',(select jsonb_agg(jsonb_build_object('barcode',lpad((100000+i)::text,8,'0'),'quantity',case when i between 414 and 518 then 5 else 4 end) order by i) from generate_series(1,836) i)) order by loc)::text as reference_items
from generate_series(1,67) loc \gset
select (now()-interval '1 day')::text as stamp \gset
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
set local statement_timeout='8s';
select public.branchline_begin_import_plan(repeat('c',64),3,false)->>'id' as plan \gset
select public.branchline_import_plan_step(:'plan'::uuid,0,'branchline_add_inventory_catalog',jsonb_build_object('p_items',:'additions'::jsonb));
select public.branchline_import_plan_step(:'plan'::uuid,1,'import_unified_inventory',jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',:'stamp'::timestamptz,'p_files','synthetic-scale.xlsx','p_items',:'live_items'::jsonb));
select public.branchline_import_plan_step(:'plan'::uuid,2,'import_ptg_location_quantities',jsonb_build_object('p_reported_at',:'stamp'::timestamptz,'p_locations',:'reference_items'::jsonb));
-- Identical reference request must recover, not write a newer snapshot.
select public.branchline_import_plan_step(:'plan'::uuid,2,'import_ptg_location_quantities',jsonb_build_object('p_reported_at',:'stamp'::timestamptz,'p_locations',:'reference_items'::jsonb));
reset role;
set local statement_timeout='0';
do $$begin
 if exists(select 1 from qa_before b left join public.products p using(id) where to_jsonb(p) is distinct from b.evidence) then raise exception 'Curated catalog overwritten';end if;
 if exists(select 1 from qa_other_stock b left join public.inventory_stock s using(branch_id,barcode) where to_jsonb(s) is distinct from b.evidence) then raise exception 'Other branch stock changed';end if;
 if (select count(*) from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011' and quantity>0)<>836 then raise exception 'Positive SKU count mismatch';end if;
 if (select sum(quantity) from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011')<>3449 then raise exception 'Live units mismatch';end if;
 if (select count(*) from public.inventory_serials where branch_id='00000000-0000-0000-0000-000000000011' and status='available')<>1652 then raise exception 'Serial count mismatch';end if;
 if (select count(*) from public.ptg_location_quantity_reports)<>67 or (select count(*) from public.ptg_location_quantities)<>67*836 then raise exception 'Reference coverage mismatch';end if;
 if (select count(*) from public.products where barcode between '00108122' and '00108321')<>800 then raise exception 'Missing catalog entries not inserted for four branches';end if;
end $$;
rollback;
select 'PASS: synthetic 8,321 items / 4 branches / 67 locations / 836 live rows / 3,449 units / 1,652 serials; each reviewed RPC within 8 seconds' as evidence;
