-- Actual live trigger definitions, read-only catalog metadata; disposable test only.
CREATE OR REPLACE FUNCTION public.confirmed_product_brand(p_brand text, p_description text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
select case
when brand='ALPHA' then 'ALPHA STEEL'
when brand='MULTI' then 'MULTI-PURPOSE'
when brand='ROYAL' then 'ROYAL KLUDGE'
when brand='TOUGH' then 'TOUGH MAMA'
when brand='FISHER' and description ~ '^FISHER & PAYKEL( |$)' then 'FISHER & PAYKEL'
when brand='G' and description ~ '^G SKILL( |$)' then 'G SKILL'
when brand='LAGERMANIA' then 'LA GERMANIA'
when brand='LA' and description ~ '^LA GERMANIA( |$)' then 'LA GERMANIA'
when brand='LA' and description ~ '^LA-Z-BOY( |$)' then 'LA-Z-BOY'
when brand='AMERICAN' and description ~ '^AMERICAN HOME( |$)' then 'AMERICAN HOME'
when brand='AMERICAN' and description ~ '^AMERICAN MASTER( |$)' then 'AMERICAN MASTER'
else p_brand end
from (select upper(regexp_replace(trim(coalesce(p_brand,'')),'[[:space:]]+',' ','g')) as brand,upper(regexp_replace(trim(coalesce(p_description,'')),'[[:space:]]+',' ','g')) as description) source;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_confirmed_product_brand()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
new.brand:=public.confirmed_product_brand(new.brand,new.model_description);
if upper(trim(new.brand)) in ('LA','AMERICAN','FISHER','G') then
raise exception 'Barcode %: brand "%" is ambiguous. Supply the confirmed full brand (LA GERMANIA / LA-Z-BOY, AMERICAN HOME / AMERICAN MASTER, FISHER & PAYKEL or G SKILL); no brand was guessed.',new.barcode,new.brand;
end if;
return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.inventory_classification_admin_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if not public.is_dealer_admin(old.dealer_id) and not (
    session_user='postgres' and current_setting('role',true)='none'
    and auth.uid() is null and current_setting('branchline.catalog_metadata_repair',true)='on'
  ) then
    raise exception 'Only an administrator can classify products with missing brand or category.';
  end if;
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.inventory_products_sync_statement()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if tg_op='UPDATE' then
    if not exists(
      select 1 from inventory_changed_products n
      join inventory_previous_products o on o.id=n.id
      where (n.dealer_id,n.branch_id,n.barcode,n.brand,n.model_description,n.category,n.sub_category)
        is distinct from (o.dealer_id,o.branch_id,o.barcode,o.brand,o.model_description,o.category,o.sub_category)
    ) then return null; end if;
  end if;
  with metadata as materialized (
    select distinct on (dealer_id,barcode) dealer_id,barcode,brand,model_description,category,sub_category
    from inventory_changed_products order by dealer_id,barcode,branch_id
  )
  update public.sale_lines l set brand=p.brand,model_description=p.model_description,
    category=p.category,sub_category=p.sub_category
    from metadata p where l.dealer_id=p.dealer_id and l.barcode=p.barcode
      and (l.brand,l.model_description,l.category,l.sub_category)
        is distinct from (p.brand,p.model_description,p.category,p.sub_category);

  with latest as materialized (
    select b.branch_id,s.id from (select distinct branch_id from inventory_changed_products) b
    cross join lateral (
      select id from public.inventory_snapshots where branch_id=b.branch_id
      order by imported_at desc,id desc limit 1
    ) s
  )
  insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
    select p.branch_id,p.barcode,0,false,s.id
    from inventory_changed_products p join latest s on s.branch_id=p.branch_id
    on conflict do nothing;
  return null;
end;
$function$;
create trigger confirmed_product_brand before insert or update of brand,model_description on public.products for each row execute function public.enforce_confirmed_product_brand();
create trigger inventory_classification_admin_only before update of brand,category,sub_category on public.products for each row when (
 ((old.brand is null or btrim(old.brand)='' or lower(btrim(old.brand))='unclassified' or old.category is null or btrim(old.category)='') and
 (nullif(btrim(old.brand),'') is distinct from nullif(btrim(new.brand),'') or nullif(btrim(old.category),'') is distinct from nullif(btrim(new.category),'')))
 or nullif(btrim(old.sub_category),'') is distinct from nullif(btrim(new.sub_category),'')
) execute function public.inventory_classification_admin_only();
create trigger inventory_product_sync after insert on public.products referencing new table as inventory_changed_products for each statement execute function public.inventory_products_sync_statement();
create trigger inventory_product_update_sync after update on public.products referencing old table as inventory_previous_products new table as inventory_changed_products for each statement execute function public.inventory_products_sync_statement();
