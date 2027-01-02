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
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
 if auth.uid() is null or not public.is_dealer_admin(p_dealer_id) then raise exception 'Administrator required' using errcode='42501';end if;
 if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'Expected product array' using errcode='22023';end if;
 if jsonb_array_length(p_items) not between 1 and 1000 then raise exception 'Import 1-1000 items per batch' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,srp numeric)
    where coalesce(public.normalize_barcode(x.barcode),'')='' or x.srp<0 or x.srp::text in ('NaN','Infinity','-Infinity')) then raise exception 'Invalid barcode or SRP' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text)
    group by public.normalize_barcode(x.barcode) having count(*)>1) then raise exception 'Duplicate normalized barcode' using errcode='22023';end if;
 if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,description text)
    left join public.global_products g on g.dealer_id=p_dealer_id and g.barcode=public.normalize_barcode(x.barcode)
    where coalesce(nullif(btrim(x.description),''),g.model_description) is null) then raise exception 'New product requires description' using errcode='22023';end if;
 with input as (
   select public.normalize_barcode(x.barcode) as barcode,nullif(btrim(x.description),'') as description,
     nullif(btrim(x.brand),'') as brand,nullif(btrim(x.category),'') as category,
     nullif(btrim(x.sub_category),'') as sub_category,x.srp
   from jsonb_to_recordset(p_items) x(barcode text,description text,brand text,category text,sub_category text,srp numeric)
 )
 insert into public.global_products(dealer_id,barcode,model_description,brand,category,sub_category,srp)
 select p_dealer_id,x.barcode,coalesce(x.description,g.model_description),x.brand,x.category,x.sub_category,x.srp
 from input x
 left join public.global_products g on g.dealer_id=p_dealer_id and g.barcode=x.barcode
 order by x.barcode
 on conflict(dealer_id,barcode) do update set
 model_description=coalesce((select i.description from input i where i.barcode=excluded.barcode),global_products.model_description),
 brand=coalesce(excluded.brand,global_products.brand),
 category=coalesce(excluded.category,global_products.category),
 sub_category=coalesce(excluded.sub_category,global_products.sub_category),
 srp=coalesce(excluded.srp,global_products.srp),updated_at=now();
 return jsonb_build_object('products',jsonb_array_length(p_items),'scope','global_catalog');
end $$;
revoke all on function public.import_global_products(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.import_global_products(uuid,jsonb) to authenticated;
