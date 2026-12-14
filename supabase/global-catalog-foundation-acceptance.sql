begin;
do $fixtures$ declare a public.profiles%rowtype;b public.branches%rowtype;begin
 select * into strict a from public.profiles where role='admin' and active;
 select * into b from public.branches where dealer_id=a.dealer_id order by id limit 1;
 insert into public.products(dealer_id,branch_id,barcode,model_description,brand,category,sub_category,srp)
 select a.dealer_id,id,'99009601','SYNTHETIC GLOBAL SPEAKER','LG','AUDIO','SPEAKER',2000 from public.branches where dealer_id=a.dealer_id;
 perform set_config('qa.dealer',a.dealer_id::text,true);
 perform set_config('qa.admin',a.id::text,true);
end $fixtures$;
\ir global-catalog-foundation-candidate.sql

do $fixture$ declare b public.branches%rowtype; d uuid; other uuid; new_branch uuid; ps uuid;begin
 d:=current_setting('qa.dealer')::uuid;
 select * into b from public.branches where dealer_id=d order by id limit 1;
 insert into public.branches(dealer_id,district_id,name,code) values(d,b.district_id,'SYNTHETIC NEW BRANCH','QAGLOBAL') returning id into new_branch;
 select id into strict ps from public.profiles where role='ps' and active;
 update public.profiles set branch_id=new_branch,district_id=b.district_id where id=ps;
 insert into public.dealers(name) values('SYNTHETIC OTHER DEALER') returning id into other;
 insert into public.global_products(dealer_id,barcode,model_description) values(other,'99009601','OTHER DEALER PRODUCT');
 perform set_config('qa.ps',ps::text,true);
 perform set_config('qa.other',other::text,true);
 perform set_config('qa.branch',new_branch::text,true);
 perform set_config('qa.stock_count',(select count(*)::text from public.inventory_stock),true);
 perform set_config('qa.sales_count',(select count(*)::text from public.sale_lines),true);
 perform set_config('request.jwt.claim.sub',current_setting('qa.admin'),true);
 perform set_config('request.jwt.claim.role','authenticated',true);
end $fixture$;
set local role authenticated;
do $check$ begin
 if (select count(*) from public.global_products where barcode='99009601')<>1 then raise exception 'Backfill did not deduplicate or scope';end if;
 perform public.import_global_products(current_setting('qa.dealer')::uuid,'[{"barcode":"99009602","description":"SYNTHETIC BLANK METADATA","brand":"","category":"","sub_category":"","srp":null}]');
 perform public.import_global_products(current_setting('qa.dealer')::uuid,'[{"barcode":"99009601","description":"","brand":"","category":"","sub_category":"","srp":null}]');
 if not exists(select 1 from public.global_products where barcode='99009601' and brand='LG' and category='AUDIO' and sub_category='SPEAKER' and srp=2000) then raise exception 'Blank overwrite';end if;
 if not exists(select 1 from public.global_products where barcode='99009602' and brand is null and category is null and srp is null) then raise exception 'Blank record not accepted';end if;
 begin
 perform public.import_global_products(current_setting('qa.dealer')::uuid,'[{"description":"MISSING BARCODE"}]');
 raise exception 'Missing barcode accepted';
 exception when invalid_parameter_value then null;end;
 begin
 perform public.import_global_products(current_setting('qa.other')::uuid,'[{"barcode":"99009603","description":"UNAUTHORIZED"}]');
 raise exception 'Cross-dealer write permitted';
 exception when insufficient_privilege then null;end;
end $check$;
reset role;
select set_config('request.jwt.claim.sub',current_setting('qa.ps'),true);
set local role authenticated;
do $check$ begin
 if (select count(*) from public.global_products where barcode in ('99009601','99009602'))<>2 then raise exception 'New branch salesperson cannot see shared products';end if;
 if exists(select 1 from public.global_products where dealer_id=current_setting('qa.other')::uuid) then raise exception 'Cross-dealer data exposed';end if;
 begin
 perform public.import_global_products(current_setting('qa.dealer')::uuid,'[{"barcode":"99009604","description":"UNAUTHORIZED"}]');
 raise exception 'Nonadmin import permitted';
 exception when insufficient_privilege then null;end;
end $check$;
reset role;
do $check$ begin
 if exists(select 1 from public.products where branch_id=current_setting('qa.branch')::uuid) then raise exception 'New branch contains copied products';end if;
 if (select count(*) from public.inventory_stock)<>current_setting('qa.stock_count')::bigint or (select count(*) from public.sale_lines)<>current_setting('qa.sales_count')::bigint then raise exception 'Stock or sales modified';end if;
 if has_table_privilege('anon','public.global_products','select') or has_function_privilege('anon','public.import_global_products(uuid,jsonb)','execute') then raise exception 'Anonymous access';end if;
end $check$;
rollback;
select 'Deduplicated backfill, blank imports, existing metadata preservation, future branch read, dealer isolation, role checks and unchanged stock/sales passed; fixtures rolled back' as result;
