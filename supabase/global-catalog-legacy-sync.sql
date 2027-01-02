-- Preserve historical line snapshots. Keep existing zero-stock initialization.
do $guard$
declare
  previous text;
  revised text;
begin
  select pg_get_functiondef(oid) into strict previous from pg_proc
  where oid='public.inventory_products_sync_statement()'::regprocedure
    and md5(prosrc) in ('00b2d2c74ac84b5af61f99def4a1e093','acb9f04eb92952dd47a01849791239e0');
  revised:=regexp_replace(previous,'with metadata as materialized .*?with latest as materialized','with latest as materialized','is');
  if revised=previous or revised ilike '%update public.sale_lines%' then
    raise exception 'Historical snapshot update was not isolated';
  end if;
  execute revised;
end
$guard$;

-- Only authorized administrator writes can publish a shared product. Leave
-- conflicting branch versions in place until the last branch is reconciled.
create or replace function branchline_private.sync_catalog_statement()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
begin
  select dealer_id into dealer from public.profiles where id=auth.uid() and active and role='admin';
  if dealer is null or not public.is_dealer_admin(dealer) then return null; end if;
  if not exists(select 1 from catalog_changes where dealer_id=dealer) then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  with touched as (
    select distinct barcode from catalog_changes where dealer_id=dealer
  ), consistent as (
    select p.barcode,min(p.model_description) as description,min(p.brand) as brand,
      min(p.category) as category,min(p.sub_category) as sub_category,min(p.srp) as srp
    from public.products p join touched t on t.barcode=p.barcode
    where p.dealer_id=dealer and p.active and p.barcode=public.normalize_barcode(p.barcode)
    group by p.barcode
    having count(distinct jsonb_build_array(p.model_description,p.brand,p.category,p.sub_category,p.srp))=1
  )
  insert into public.global_products as g(dealer_id,barcode,model_description,brand,category,sub_category,srp)
    select dealer,barcode,description,nullif(btrim(brand),''),nullif(btrim(category),''),
      nullif(btrim(sub_category),''),srp from consistent order by barcode
    on conflict(dealer_id,barcode) do update set
      model_description=excluded.model_description,
      brand=coalesce(excluded.brand,g.brand),category=coalesce(excluded.category,g.category),
      sub_category=coalesce(excluded.sub_category,g.sub_category),srp=coalesce(excluded.srp,g.srp),
      legacy_deleted_at=null,updated_at=now();
  if tg_op='UPDATE' then
    update public.global_products g set legacy_deleted_at=now()
    where g.dealer_id=dealer and exists (
      select 1 from catalog_before o where o.dealer_id=dealer and o.barcode=g.barcode and o.active
    ) and not exists (
      select 1 from public.products p where p.dealer_id=dealer and p.barcode=g.barcode and p.active
    );
  end if;
  return null;
end
$$;
revoke all on function branchline_private.sync_catalog_statement() from public,anon,authenticated;
create or replace trigger global_catalog_after_insert after insert on public.products
  referencing new table as catalog_changes for each statement
  execute function branchline_private.sync_catalog_statement();
create or replace trigger global_catalog_after_update after update on public.products
  referencing new table as catalog_changes old table as catalog_before for each statement
  execute function branchline_private.sync_catalog_statement();
