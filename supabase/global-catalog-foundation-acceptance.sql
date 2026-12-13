begin;
do $fixtures$ declare a public.profiles%rowtype;b public.branches%rowtype;begin
 select * into strict a from public.profiles where role='admin' and active;
 select * into b from public.branches where dealer_id=a.dealer_id order by id limit 1;
 insert into public.products(dealer_id,branch_id,barcode,model_description,brand,category,sub_category,srp)
 select a.dealer_id,id,'99009601','SYNTHETIC GLOBAL SPEAKER','LG','AUDIO','SPEAKER',2000 from public.branches where dealer_id=a.dealer_id;
 perform set_config('qa.dealer',a.dealer_id::text,true);
 perform set_config('qa.admin',a.id::text,true);
end $fixtures$;
-- Apply global-catalog-foundation-candidate.sql here within this transaction.
-- Phase 1: canonical dealer-wide catalog. Additive; no existing table or
-- writer is replaced. Do not release clients until compatibility gates pass.
lock table public.products in share mode;
do $guard$
begin
 if exists(select 1 from public.products where active and public.normalize_barcode(barcode)<>barcode) then
   raise exception 'Normalize existing catalog identities before migration';
 end if;
 if exists(select 1 from public.products where active group by dealer_id,barcode
    having count(distinct jsonb_build_array(model_description,brand,category,sub_category,srp))>1) then
   raise exception 'Conflicting branch catalog metadata; reconcile before migration';
 end if;
end $guard$;
create table public.global_products (
 dealer_id uuid not null references public.dealers(id) on delete restrict,
 barcode text not null check (length(btrim(barcode))>0 and barcode=public.normalize_barcode(barcode)),
 model_description text not null check(length(btrim(model_description))>0),
 brand text,
 category text,
 sub_category text,
 srp numeric check(srp is null or (srp>=0 and srp::text not in ('NaN','Infinity','-Infinity'))),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 primary key(dealer_id,barcode)
);
alter table public.global_products enable row level security;
revoke all on public.global_products from public, anon, authenticated;
grant select,insert,update on public.global_products to authenticated;
create policy global_products_read on public.global_products for select to authenticated
 using ((select auth.uid()) is not null and public.is_dealer_member(dealer_id));
create policy global_products_insert on public.global_products for insert to authenticated
 with check ((select auth.uid()) is not null and public.is_dealer_admin(dealer_id));
create policy global_products_update on public.global_products for update to authenticated
 using ((select auth.uid()) is not null and public.is_dealer_admin(dealer_id))
 with check ((select auth.uid()) is not null and public.is_dealer_admin(dealer_id));
insert into public.global_products(dealer_id,barcode,model_description,brand,category,sub_category,srp,created_at,updated_at)
select dealer_id,barcode,min(model_description),nullif(btrim(min(brand)),''),
 nullif(btrim(min(category)),''),nullif(btrim(min(sub_category)),''),min(srp),min(created_at),max(updated_at)
from public.products where active group by dealer_id,barcode;
do $guard$
begin
 if (select count(*) from public.global_products)<>(select count(*) from (select distinct dealer_id,barcode from public.products where active) x) then raise exception 'Backfill count mismatch';end if;
end $guard$;

-- Candidate global-only writer. Existing legacy writers remain in service
-- until their compatibility and cross-project synchronization are tested.
create function public.import_global_products(p_dealer_id uuid,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $
declare v_rows integer;
begin
 if auth.uid() is null or not public.is_dealer_admin(p_dealer_id) then raise exception 'Administrator required' using errcode='42501';end if;
 if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'Expected product array' using errcode='22023';end if;
 if jsonb_array_length(p_items) not between 1 and 1000 then raise exception 'Import 1-1000 items per batch' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,srp numeric)
    where public.normalize_barcode(x.barcode)='' or x.srp<0 or x.srp::text in ('NaN','Infinity','-Infinity')) then raise exception 'Invalid barcode or SRP' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text)
    group by public.normalize_barcode(x.barcode) having count(*)>1) then raise exception 'Duplicate normalized barcode' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,description text)
    left join public.global_products g on g.dealer_id=p_dealer_id and g.barcode=public.normalize_barcode(x.barcode)
    where coalesce(nullif(btrim(x.description),''),g.model_description) is null) then raise exception 'New product requires description' using errcode='22023';end if;
 insert into public.global_products(dealer_id,barcode,model_description,brand,category,sub_category,srp)
 select p_dealer_id,public.normalize_barcode(x.barcode),coalesce(nullif(btrim(x.description),''),g.model_description),
 nullif(btrim(x.brand),''),nullif(btrim(x.category),''),nullif(btrim(x.sub_category),''),x.srp
 from jsonb_to_recordset(p_items) x(barcode text,description text,brand text,category text,sub_category text,srp numeric)
 left join public.global_products g on g.dealer_id=p_dealer_id and g.barcode=public.normalize_barcode(x.barcode)
 on conflict(dealer_id,barcode) do update set
 model_description=excluded.model_description,
 brand=coalesce(excluded.brand,global_products.brand),
 category=coalesce(excluded.category,global_products.category),
 sub_category=coalesce(excluded.sub_category,global_products.sub_category),
 srp=coalesce(excluded.srp,global_products.srp),updated_at=now();
 get diagnostics v_rows=row_count;
 return jsonb_build_object('products',v_rows,'scope','global_catalog');
end $;
revoke all on function public.import_global_products(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.import_global_products(uuid,jsonb) to authenticated;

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