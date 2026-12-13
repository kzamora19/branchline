-- Install atomically after the shared catalog and transaction bridge.
-- The inventory RPCs enforce inventory-specific access before consulting this
-- private view. Keep inactive branch rows as explicit exclusions.
create or replace view branchline_private.inventory_catalog_products
with (security_invoker=true) as
  select dealer_id,branch_id,barcode,model_description,brand,category,sub_category,srp,active
  from public.products
  union all
  select g.dealer_id,b.id,g.barcode,g.model_description,coalesce(g.brand,''),
         g.category,g.sub_category,g.srp,true
  from public.global_products g join public.branches b on b.dealer_id=g.dealer_id
  where g.legacy_deleted_at is null and not exists (
    select 1 from public.products p where p.branch_id=b.id and p.barcode=g.barcode
  );
revoke all on branchline_private.inventory_catalog_products from public,anon,authenticated;

-- Match the reviewed staging and production versions. Keep their authorization,
-- snapshot validation, inventory locking, serial handling and receipt contracts.
do $migration$
declare
  candidate record;
  definition text;
  revised text;
  first_pos integer;
  last_pos integer;
  product_insert text := $products$
  -- Quantity reports may add missing identities. Existing descriptions,
  -- classifications, SRPs and historical invoices belong to the catalog.
  if v_admin then
    insert into public.global_products(dealer_id,barcode,model_description)
      select v_dealer,i.barcode,i.description
      from jsonb_to_recordset(v_items) i(barcode text,description text)
      where not exists (
        select 1 from public.products p where p.dealer_id=v_dealer and p.barcode=i.barcode
      )
      order by i.barcode
      on conflict(dealer_id,barcode) do nothing;
  end if;
  insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
    select b.dealer_id,b.id,i.barcode,'Unclassified',i.description,null,null,null
    from public.branches b cross join jsonb_to_recordset(v_items) i(barcode text,description text)
    where b.dealer_id=v_dealer and not exists (
      select 1 from public.global_products g
      where g.dealer_id=b.dealer_id and g.barcode=i.barcode
    )
    order by b.id,i.barcode
    on conflict(branch_id,barcode) do nothing;
  if exists (
    select 1 from jsonb_to_recordset(v_items) i(barcode text,quantity integer)
    left join branchline_private.inventory_catalog_products p on p.branch_id=p_branch and p.barcode=i.barcode
    where i.quantity>0 and not coalesce(p.active,false)
  ) then raise exception 'Positive stock for an inactive product requires separate catalog review.'; end if;

  update public.inventory_stock s set quantity=0,snapshot_id=v_id
    where s.branch_id=p_branch and not exists (
      select 1 from branchline_private.inventory_catalog_products p
      where p.branch_id=p_branch and p.barcode=s.barcode and p.active
    );
  $products$;
begin
  for candidate in select * from (values
    ('inventory_catalog','b02d7676b095282b353af615bf5d7afc',null),
    ('import_inventory','df27bc99695fb879dc4ab8e9e1b3d5bd','dc3d15a18a0e3f6935a8e10d54c5cdc7'),
    ('import_unified_inventory','d4b40a15f4009674bb089f05ff159287','6d610813831ec1637c04953837492459'),
    ('inventory_resolve_transfer_line','1192b8c27b93f3942707b7ae5e48b15d',null),
    ('process_sales_return','a70b65ee08e8ba38c7df1be8d2402b91',null)
  ) as versions(routine,staging,production)
  loop
    select pg_get_functiondef(p.oid) into strict definition
    from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=candidate.routine
      and p.prosecdef and md5(p.prosrc) in (candidate.staging,candidate.production);
    if candidate.routine='inventory_catalog' then
      revised:=replace(definition,'join public.products p','join branchline_private.inventory_catalog_products p');
    elsif candidate.routine='process_sales_return' then
      revised:=replace(definition,
        'if not exists(select 1 from public.products where branch_id=s.branch_id and barcode=l.barcode) then',
        'if not exists(select 1 from branchline_private.inventory_catalog_products where branch_id=s.branch_id and barcode=l.barcode) then');
    elsif candidate.routine='inventory_resolve_transfer_line' then
      revised:=replace(definition,'from public.products where branch_id=t.from_branch and barcode=t.barcode',
        'from public.products where branch_id=t.from_branch and barcode=t.barcode
          and not exists(select 1 from public.global_products g where g.dealer_id=public.products.dealer_id
            and g.barcode=t.barcode and g.legacy_deleted_at is null)');
    else
      first_pos:=strpos(definition,'insert into public.products(');
      last_pos:=strpos(definition,'insert into public.inventory_stock(');
      if first_pos=0 or last_pos<=first_pos then raise exception 'Unknown stock writer'; end if;
      revised:=left(definition,first_pos-1)||product_insert||substr(definition,last_pos);
      revised:=replace(revised,'from public.products p left join jsonb_to_recordset(v_items)',
        'from branchline_private.inventory_catalog_products p left join jsonb_to_recordset(v_items)');
      if revised ilike '%update public.sale_lines%' then raise exception 'Unexpected historical write'; end if;
    end if;
    if definition=revised then raise exception 'Unknown catalog path in %',candidate.routine; end if;
    execute revised;
  end loop;
end
$migration$;
