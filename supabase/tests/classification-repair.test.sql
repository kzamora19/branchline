\set ON_ERROR_STOP on
begin;
-- Set up curated and unclassified records with the real sync trigger active.
insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00077777','Unclassified','QA ORIGINAL',null,null,42),
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012','00077777','CURATED','QA OTHER',null,null,43);
insert into public.sale_lines(id,dealer_id,branch_id,barcode,model_description,brand,category,sub_category,quantity,selling_price,srp)
values('00000000-0000-0000-0000-000000000098','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00077777','HISTORICAL','OLD BRAND','OLD CATEGORY','OLD SUB',1,41,42);
create temp table before_repair_stock as select branch_id,barcode,to_jsonb(s) evidence from public.inventory_stock s;
create temp table before_repair_lines as select id,to_jsonb(l) evidence from public.sale_lines l;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $$declare p uuid; q jsonb:='{"p_items":[{"barcode":"00077777","brand":"QA BRAND","category":"TV","sub_category":"LED","evidence":"QA MEMO"}]}';r jsonb;begin
 if not public.branchline_missing_classification_codes() ? '00077777' then raise exception 'Missing product not discovered';end if;
 r:=public.branchline_classification_review(q->'p_items',false);
 if (r->>'rows')::int<>1 or (r->>'brand_fields')::int<>1 or (r->>'category_fields')::int<>1 or (r->>'subcategory_fields')::int<>1 then raise exception 'Incorrect fill-only preview: %',r;end if;
 p:=(public.branchline_begin_import_plan(repeat('d',64),1,false)->>'id')::uuid;
 r:=public.branchline_import_plan_step(p,0,'branchline_fill_missing_classifications',q);
 if r is distinct from public.branchline_import_plan_step(p,0,'branchline_fill_missing_classifications',q) then raise exception 'Classification receipt replay mismatch';end if;
 if (public.branchline_classification_review(q->'p_items',false)->>'rows')::int<>0 then raise exception 'Repair is not idempotent';end if;
end $$;
reset role;
do $$begin
 if not exists(select 1 from public.products where barcode='00077777' and branch_id='00000000-0000-0000-0000-000000000011' and brand='QA BRAND' and category='TV' and sub_category='LED' and model_description='QA ORIGINAL' and srp=42) then raise exception 'Missing metadata not filled';end if;
 if not exists(select 1 from public.products where barcode='00077777' and branch_id='00000000-0000-0000-0000-000000000012' and brand='CURATED' and category is null and sub_category is null and model_description='QA OTHER' and srp=43) then raise exception 'Conflicting curated record changed';end if;
 if exists(select 1 from before_repair_lines b left join public.sale_lines l using(id) where to_jsonb(l) is distinct from b.evidence) then raise exception 'Historical line changed by sync trigger';end if;
 if exists(select 1 from before_repair_stock b full join public.inventory_stock s using(branch_id,barcode) where to_jsonb(s) is distinct from b.evidence) then raise exception 'Stock changed by classification repair';end if;
 if has_function_privilege('anon','public.branchline_classification_review(jsonb,boolean)','execute') then raise exception 'Anon classification repair access';end if;
end $$;
rollback;
-- Existing full catalog correction retains its explicit catalog semantics but
-- must not rewrite historical metadata or stock through the trigger.
begin;
insert into public.sale_lines(id,dealer_id,branch_id,barcode,model_description,brand,category,sub_category,quantity,selling_price,srp) values('00000000-0000-0000-0000-000000000096','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000529','HISTORICAL ORIGINAL','OLD','OLD CAT','OLD SUB',1,42,42);
create temp table catalog_history_before as select id,to_jsonb(l) evidence from public.sale_lines l;
create temp table catalog_stock_before as select branch_id,barcode,to_jsonb(s) evidence from public.inventory_stock s;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
select public.import_unified_products('[{"barcode":"00000529","brand":"QA BRAND","description":"QA CORRECTED CATALOG","category":"TV","sub_category":"LED","srp":99}]'::jsonb);
reset role;
do $$begin
 if exists(select 1 from catalog_history_before b left join public.sale_lines l using(id) where to_jsonb(l) is distinct from b.evidence) then raise exception 'Explicit catalog correction changed historical transaction';end if;
 if exists(select 1 from catalog_stock_before b full join public.inventory_stock s using(branch_id,barcode) where to_jsonb(s) is distinct from b.evidence) then raise exception 'Explicit catalog correction changed stock';end if;
end $$;
rollback;

-- An exact forecast barcode with no brand may fill category/subcategory only.
begin;
insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
values('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00077778','Unclassified','QA FORECAST PRODUCT',null,null,42),
('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012','00077778','CURATED','QA OTHER','AIRCON',null,43);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $$declare q jsonb:='[{"barcode":"00077778","brand":"","category":"TV","sub_category":"LED","evidence":"QA Forecast 2026"}]';r jsonb;begin
 r:=public.branchline_classification_review(q,false);
 if (r->>'rows')::int<>1 or (r->>'brand_fields')::int<>0 or (r->>'category_fields')::int<>1 or (r->>'subcategory_fields')::int<>1 then raise exception 'Category-only preview mismatch: %',r;end if;
 perform public.branchline_fill_missing_classifications(q);
end $$;
reset role;
do $$begin
 if not exists(select 1 from public.products where barcode='00077778' and branch_id='00000000-0000-0000-0000-000000000011' and brand='Unclassified' and category='TV' and sub_category='LED' and srp=42) then raise exception 'Category-only repair incorrectly changed brand or price';end if;
 if not exists(select 1 from public.products where barcode='00077778' and branch_id='00000000-0000-0000-0000-000000000012' and brand='CURATED' and category='AIRCON' and sub_category is null and srp=43) then raise exception 'Category-only repair overrode existing category';end if;
end $$;
rollback;
