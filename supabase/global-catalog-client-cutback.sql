-- Executed under the migration owner inside a controlled cutback transaction.
-- Materialize missing branch records only. Any metadata drift aborts the cutback.
do $cutback$
begin
  lock table public.branches,public.global_products,public.products in share row exclusive mode;
  -- The insert-only initializer would otherwise create zero-stock rows.
  -- This transaction excludes concurrent writers. A failed block restores the trigger.
  if not exists (
    select 1 from pg_trigger where tgrelid='public.products'::regclass
      and tgname='inventory_product_sync' and tgtype=4 and tgenabled='O'
      and tgfoid='public.inventory_products_sync_statement()'::regprocedure
  ) then raise exception 'Unexpected inventory initializer'; end if;
  if exists (
    select 1 from public.products p join public.global_products g using(dealer_id,barcode)
    where p.active and g.legacy_deleted_at is null and
      (p.model_description,nullif(btrim(p.brand),''),p.category,p.sub_category,p.srp)
        is distinct from (g.model_description,g.brand,g.category,g.sub_category,g.srp)
  ) then raise exception 'Reconcile divergent legacy rows before client cutback'; end if;
  alter table public.products disable trigger inventory_product_sync;
  insert into public.products(dealer_id,branch_id,barcode,model_description,brand,category,sub_category,srp)
    select g.dealer_id,b.id,g.barcode,g.model_description,coalesce(g.brand,''),g.category,g.sub_category,g.srp
    from public.global_products g join public.branches b on b.dealer_id=g.dealer_id
    where g.legacy_deleted_at is null and not exists (
      select 1 from public.products p where p.branch_id=b.id and p.barcode=g.barcode
    )
    order by g.dealer_id,b.id,g.barcode
    on conflict (branch_id,barcode) do nothing;
  alter table public.products enable trigger inventory_product_sync;
  if exists (
    select 1 from public.global_products g join public.branches b on b.dealer_id=g.dealer_id
    left join public.products p on p.branch_id=b.id and p.dealer_id=b.dealer_id and p.barcode=g.barcode
    where g.legacy_deleted_at is null and (p.id is null or
      (p.active and (p.model_description,nullif(btrim(p.brand),''),p.category,p.sub_category,p.srp)
        is distinct from (g.model_description,g.brand,g.category,g.sub_category,g.srp)))
  ) then raise exception 'Incomplete legacy projection'; end if;
end
$cutback$;
