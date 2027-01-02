-- Install after shared inventory. Keep the existing RPC signatures and plan IDs.
-- Only an explicit client cutback may materialize absent compatibility records.
-- Match production optional-brand rules for legacy projection.
alter table public.products drop constraint if exists products_brand_check;
create or replace function public.import_unified_products(p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  imported jsonb;
  changed integer;
begin
  select dealer_id into dealer from public.profiles where id=auth.uid() and active and role='admin';
  if dealer is null or not public.is_dealer_admin(dealer) then
    raise exception 'Administrator required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text)
    group by lower(public.normalize_barcode(x.barcode)) having count(*)>1) then
    raise exception 'Consolidate duplicate barcodes before saving' using errcode='22023';
  end if;
  -- Preserve existing optional metadata if a branch-only identity predates sync.
  if exists(
    select p.barcode from public.products p where p.dealer_id=dealer and p.active
      and p.barcode in (select public.normalize_barcode(x->>'barcode') from jsonb_array_elements(p_items) x)
    group by p.barcode having count(distinct (p.model_description,p.brand,p.category,p.sub_category,p.srp))>1
  ) then raise exception 'Resolve conflicting branch details before importing'; end if;
  insert into public.global_products(dealer_id,barcode,model_description,brand,category,sub_category,srp)
    select distinct on (p.barcode) dealer,p.barcode,p.model_description,nullif(trim(p.brand),''),p.category,p.sub_category,p.srp
    from public.products p where p.dealer_id=dealer and p.active
      and p.barcode in (select public.normalize_barcode(x->>'barcode') from jsonb_array_elements(p_items) x)
      and not exists(select 1 from public.global_products g where g.dealer_id=dealer and g.barcode=p.barcode)
    order by p.barcode,p.branch_id on conflict(dealer_id,barcode) do nothing;
  imported:=public.import_global_products(dealer,p_items);
  update public.global_products g set legacy_deleted_at=null
    where g.dealer_id=dealer and g.legacy_deleted_at is not null
      and g.barcode in (select public.normalize_barcode(x->>'barcode') from jsonb_array_elements(p_items) x);
  update public.products p set model_description=g.model_description,brand=coalesce(g.brand,''),
    category=g.category,sub_category=g.sub_category,srp=g.srp,updated_at=now()
    from public.global_products g
    where p.active and p.dealer_id=dealer and g.dealer_id=dealer and p.barcode=g.barcode
      and g.barcode in (select public.normalize_barcode(x->>'barcode') from jsonb_array_elements(p_items) x)
      and (p.model_description,p.brand,p.category,p.sub_category,p.srp,p.active)
        is distinct from (g.model_description,coalesce(g.brand,''),g.category,g.sub_category,g.srp,true);
  get diagnostics changed=row_count;
  return imported||jsonb_build_object('rows_written',changed);
end
$$;

create or replace function public.import_global_catalog_compatible(p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare
  result jsonb;
begin
  result:=public.import_unified_products(p_items);
  return result||jsonb_build_object('compatibility_rows',(result->>'rows_written')::integer);
end
$$;

create or replace function public.import_products(p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  batch jsonb;
  result jsonb;
  items integer:=0;
  changed integer:=0;
begin
  if not exists(select 1 from public.profiles where id=auth.uid() and active and role='admin') then
    raise exception 'Administrator required' using errcode='42501';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 5000 then
    raise exception 'Import 1-5000 products';
  end if;
  -- Retain the legacy first matching product per normalized barcode.
  for batch in
    with valid as (
      select distinct on (lower(public.normalize_barcode(value->>'barcode'))) value,ordinality
      from jsonb_array_elements(p_items) with ordinality
      where nullif(trim(value->>'barcode'),'') is not null and nullif(trim(value->>'description'),'') is not null
      order by lower(public.normalize_barcode(value->>'barcode')),ordinality
    )
    select jsonb_agg(value order by ordinality) from valid group by (ordinality-1)/1000
  loop
    result:=public.import_unified_products(batch);
    items:=items+(result->>'products')::integer;
    changed:=changed+(result->>'rows_written')::integer;
  end loop;
  if items=0 then raise exception 'No valid products with a barcode and description'; end if;
  return jsonb_build_object('products',items,'rows_written',changed,'scope','global_catalog');
end
$$;

-- The original confirmed-brand checks also apply to shared-only products.
create or replace trigger confirmed_global_product_brand
before insert or update of brand,model_description on public.global_products
for each row execute function public.enforce_confirmed_product_brand();

create or replace function public.classify_inventory_product(
  p_branch uuid,p_barcode text,p_brand text,p_category text,p_sub_category text default null
) returns void language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  code text:=public.normalize_barcode(p_barcode);
  brand_value text:=nullif(trim(p_brand),'');
  category_value text:=nullif(trim(p_category),'');
  sub_value text:=nullif(trim(p_sub_category),'');
begin
  select dealer_id into dealer from public.branches where id=p_branch;
  if auth.uid() is null or dealer is null or not public.is_dealer_admin(dealer)
    or not public.can_manage_inventory(p_branch) then raise exception 'Administrator required' using errcode='42501'; end if;
  if brand_value is null or lower(brand_value)='unclassified' or category_value is null then
    raise exception 'A confirmed brand and category are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if not exists(select 1 from branchline_private.inventory_catalog_products
      where branch_id=p_branch and barcode=code and active) then raise exception 'Product is unavailable'; end if;
  update public.products set brand=brand_value,category=category_value,sub_category=sub_value,updated_at=now()
    where dealer_id=dealer and barcode=code
      and (brand,category,sub_category) is distinct from (brand_value,category_value,sub_value);
  update public.global_products set brand=brand_value,category=category_value,sub_category=sub_value,updated_at=now()
    where dealer_id=dealer and barcode=code;
  insert into public.inventory_events(branch_id,actor_id,kind,barcode,note)
    values(p_branch,auth.uid(),'classification',code,
      'Brand: '||brand_value||'; Category: '||category_value||'; Subcategory: '||coalesce(sub_value,'(none)'));
end
$$;

-- The deployed manual editor can also edit shared-only rows. Preserve the
-- manager role restrictions on incomplete classifications and missing SRPs.
create or replace function public.update_product(
  p_old_barcode text,p_brand text,p_description text,p_barcode text,
  p_category text default null,p_sub_category text default null,p_srp numeric default null
) returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  old_code text:=lower(public.normalize_barcode(p_old_barcode));
  code text:=public.normalize_barcode(p_barcode);
  existing public.global_products%rowtype;
  branch_count integer;
  is_admin boolean;
begin
  select dealer_id,role='admin' into dealer,is_admin from public.profiles
    where id=auth.uid() and active and role in ('admin','manager','district_manager');
  if dealer is null or not public.is_dealer_member(dealer) then raise exception 'Manager required' using errcode='42501'; end if;
  if nullif(trim(p_brand),'') is null or nullif(trim(p_description),'') is null or nullif(code,'') is null then
    raise exception 'Brand, description and barcode are required';
  end if;
  if p_srp<0 or p_srp::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid SRP'; end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if (select count(distinct barcode) from (
    select barcode from public.global_products where dealer_id=dealer and lower(barcode)=old_code
    union all select barcode from public.products where dealer_id=dealer and lower(barcode)=old_code
  ) matches)>1 then raise exception 'Ambiguous barcode'; end if;
  select * into existing from public.global_products where dealer_id=dealer and lower(barcode)=old_code
    and legacy_deleted_at is null for update;
  if existing.barcode is null and not is_admin then
    raise exception 'Administrator required for legacy-only edits' using errcode='42501';
  end if;
  if existing.barcode is not null and not is_admin then
    if existing.srp is null and p_srp is not null then raise exception 'Administrator required for missing SRP'; end if;
    if (lower(coalesce(trim(existing.brand),'')) in ('','unclassified') or nullif(trim(existing.category),'') is null)
      and (existing.brand,existing.category,existing.sub_category)
        is distinct from (trim(p_brand),nullif(trim(p_category),''),nullif(trim(p_sub_category),'')) then
      raise exception 'Administrator required for incomplete classification';
    end if;
  end if;
  if lower(code)<>old_code and (
    exists(select 1 from public.global_products where dealer_id=dealer and lower(barcode)=lower(code))
    or exists(select 1 from public.products where dealer_id=dealer and lower(barcode)=lower(code))
  ) then raise exception 'Barcode already exists'; end if;
  if (existing.barcode is not null and existing.barcode<>code or lower(code)<>old_code) and exists(
    select 1 from public.inventory_stock s join public.branches b on b.id=s.branch_id
    where b.dealer_id=dealer and lower(s.barcode)=old_code
  ) then raise exception 'A stocked barcode cannot be renamed'; end if;
  update public.global_products set barcode=code,brand=trim(p_brand),model_description=trim(p_description),
    category=nullif(trim(p_category),''),sub_category=nullif(trim(p_sub_category),''),srp=p_srp,updated_at=now()
    where dealer_id=dealer and barcode=existing.barcode;
  update public.products set barcode=code,brand=trim(p_brand),model_description=trim(p_description),
    category=nullif(trim(p_category),''),sub_category=nullif(trim(p_sub_category),''),srp=p_srp,updated_at=now()
    where dealer_id=dealer and lower(barcode)=old_code;
  get diagnostics branch_count=row_count;
  if existing.barcode is null and branch_count=0 then raise exception 'That product was not found'; end if;
  return greatest(1,branch_count);
end
$$;

create or replace function public.add_product(
  p_brand text,p_description text,p_barcode text,p_category text default null,
  p_sub_category text default null,p_srp numeric default null
) returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  code text:=public.normalize_barcode(p_barcode);
  item record;
begin
  select dealer_id into dealer from public.profiles where id=auth.uid() and active
    and role in ('admin','district_manager','manager');
  if dealer is null or not public.is_dealer_member(dealer) then raise exception 'Manager required' using errcode='42501'; end if;
  if nullif(trim(p_brand),'') is null or nullif(trim(p_description),'') is null or nullif(code,'') is null then
    raise exception 'Brand, description and barcode are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if p_srp<0 or p_srp::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid SRP'; end if;
  select category,sub_category,srp into item from (
    select category,sub_category,srp,1 as priority from public.global_products
      where dealer_id=dealer and lower(barcode)=lower(code) and legacy_deleted_at is null
    union all
    select category,sub_category,srp,2 from public.products where dealer_id=dealer and lower(barcode)=lower(code)
  ) choices order by priority limit 1;
  if found then
    return public.update_product(code,p_brand,p_description,code,
      coalesce(nullif(trim(p_category),''),item.category),
      coalesce(nullif(trim(p_sub_category),''),item.sub_category),coalesce(p_srp,item.srp));
  end if;
  insert into public.global_products(dealer_id,barcode,brand,model_description,category,sub_category,srp)
    values(dealer,code,trim(p_brand),trim(p_description),nullif(trim(p_category),''),nullif(trim(p_sub_category),''),p_srp);
  return 1;
end
$$;

create or replace function public.delete_products(p_barcodes text[])
returns integer language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  codes text[];
  snapshot jsonb;
  removed integer;
begin
  select dealer_id into dealer from public.profiles where id=auth.uid() and active and role='admin';
  if dealer is null or not public.is_dealer_admin(dealer) then raise exception 'Administrator required' using errcode='42501'; end if;
  select array_agg(distinct lower(public.normalize_barcode(code))) into codes
    from unnest(p_barcodes) code where nullif(trim(code),'') is not null;
  if codes is null then raise exception 'No products selected'; end if;
  perform public.inventory_lock(id) from public.branches where dealer_id=dealer order by id;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if exists(select 1 from public.inventory_stock s join public.branches b on b.id=s.branch_id
      where b.dealer_id=dealer and lower(s.barcode)=any(codes) and s.quantity>0)
    or exists(select 1 from public.inventory_transfers t join public.branches b on b.id=t.from_branch
      where b.dealer_id=dealer and lower(t.barcode)=any(codes) and t.status='transit') then
    raise exception 'Reconcile available or in-transit stock before deleting a product';
  end if;
  select jsonb_agg(to_jsonb(x) order by barcode) into snapshot from (
    select distinct on (lower(barcode)) barcode,brand,category,sub_category,model_description as description,srp
      from branchline_private.inventory_catalog_products
      where dealer_id=dealer and lower(barcode)=any(codes)
      order by lower(barcode),branch_id
  ) x;
  if snapshot is null then return 0; end if;
  insert into public.product_deletions(dealer_id,deleted_by,product_count,snapshot)
    values(dealer,auth.uid(),jsonb_array_length(snapshot),snapshot);
  delete from public.products where dealer_id=dealer and lower(barcode)=any(codes);
  get diagnostics removed=row_count;
  return greatest(removed,jsonb_array_length(snapshot));
end
$$;

-- Inventory plan batches are insert-only, even on replay.
create or replace function public.branchline_add_inventory_catalog(p_items jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  dealer uuid;
  inserted integer;
begin
  select dealer_id into dealer from public.profiles where id=auth.uid() and active and role='admin';
  if dealer is null or not public.is_dealer_admin(dealer) then raise exception 'Administrator required' using errcode='42501'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Import 1-200 products per step' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x
    where coalesce(public.normalize_barcode(x->>'barcode'),'') !~ '^[A-Za-z0-9-]{1,64}$'
      or nullif(btrim(x->>'description'),'') is null)
    or exists(select 1 from jsonb_array_elements(p_items) x group by public.normalize_barcode(x->>'barcode') having count(*)>1)
    then raise exception 'Invalid or duplicate product identity' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  insert into public.global_products(dealer_id,barcode,model_description)
    select dealer,public.normalize_barcode(x->>'barcode'),upper(btrim(x->>'description'))
    from jsonb_array_elements(p_items) x
    where not exists(select 1 from public.products p where p.dealer_id=dealer
      and p.barcode=public.normalize_barcode(x->>'barcode'))
    order by 2 on conflict(dealer_id,barcode) do nothing;
  get diagnostics inserted=row_count;
  return jsonb_build_object('products',jsonb_array_length(p_items),'rows_added',inserted);
end
$$;
revoke all on function public.branchline_add_inventory_catalog(jsonb) from public,anon;
grant execute on function public.branchline_add_inventory_catalog(jsonb) to authenticated;
