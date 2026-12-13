alter table public.products drop constraint products_brand_check;
CREATE OR REPLACE FUNCTION public.import_unified_products(p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_profile public.profiles; v_count integer; v_rows integer;
begin
  select * into v_profile from public.profiles where id=auth.uid() and active;
  if v_profile.id is null or v_profile.role<>'admin' then raise exception 'Only administrators can import products.'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'Products must be an array.'; end if;
  if jsonb_array_length(p_items)=0 or jsonb_array_length(p_items)>1000 then raise exception 'Import 1-1000 products per step.'; end if;
  if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text,srp numeric)
    where nullif(btrim(x.barcode),'') is null or x.srp<0 or x.srp::text in ('NaN','Infinity','-Infinity')) then raise exception 'Invalid barcode or SRP.'; end if;
  if exists(select 1 from jsonb_to_recordset(p_items) x(barcode text)
    group by lower(public.normalize_barcode(x.barcode)) having count(*)>1) then raise exception 'Consolidate duplicate barcodes before saving.'; end if;
  if exists (
    select 1 from public.branches b cross join jsonb_to_recordset(p_items)
      x(barcode text,brand text,description text)
    left join public.products p on p.branch_id=b.id and p.barcode=public.normalize_barcode(x.barcode)
    where b.dealer_id=v_profile.dealer_id
      and coalesce(nullif(btrim(x.description),''),nullif(btrim(p.model_description),'')) is null
  ) then raise exception 'New catalog items require a description. Other catalog fields may remain blank.'; end if;

  insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
  select b.dealer_id,b.id,public.normalize_barcode(x.barcode),
    coalesce(nullif(btrim(x.brand),''),p.brand,''),
    coalesce(nullif(btrim(x.description),''),p.model_description),
    nullif(btrim(x.category),''),
    nullif(btrim(x.sub_category),''),
    x.srp
  from public.branches b cross join jsonb_to_recordset(p_items)
    x(barcode text,brand text,description text,category text,sub_category text,srp numeric)
  left join public.products p on p.branch_id=b.id and p.barcode=public.normalize_barcode(x.barcode)
  where b.dealer_id=v_profile.dealer_id
  on conflict(branch_id,barcode) do update set
    brand=coalesce(nullif(btrim(excluded.brand),''),public.products.brand,''),model_description=excluded.model_description,
    category=coalesce(excluded.category,public.products.category),
    sub_category=coalesce(excluded.sub_category,public.products.sub_category),
    srp=coalesce(excluded.srp,public.products.srp),active=true,updated_at=now();
  get diagnostics v_rows=row_count;
  v_count:=jsonb_array_length(p_items);
  return jsonb_build_object('products',v_count,'rows_written',v_rows);
end;
$function$
;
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
  update public.sale_lines l set brand=coalesce(nullif(btrim(p.brand),''),l.brand),model_description=p.model_description,
    category=coalesce(nullif(btrim(p.category),''),l.category),sub_category=coalesce(nullif(btrim(p.sub_category),''),l.sub_category)
    from metadata p where l.dealer_id=p.dealer_id and l.barcode=p.barcode
      and (l.brand,l.model_description,l.category,l.sub_category)
        is distinct from (coalesce(nullif(btrim(p.brand),''),l.brand),p.model_description,coalesce(nullif(btrim(p.category),''),l.category),coalesce(nullif(btrim(p.sub_category),''),l.sub_category));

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
$function$
;
