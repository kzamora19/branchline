-- Disposable fixture only; schema from read-only metadata, synthetic records.
do $$begin if current_database()<>'central_test' then raise exception 'Disposable fixture required';end if;end $$;
alter table public.profiles add column salesperson_code text;
alter table public.sales add column ps_name text,add column import_batch_id uuid,add column salesperson_code text,add unique(dealer_id,branch_id,invoice_number);
alter table public.payment_modes add column position integer default 0;
create table public.sales_import_batches(id uuid primary key, dealer_id uuid, label text, source_file text, created_by uuid, kind text default 'sales', sales_count integer default 0, lines_count integer default 0, amount numeric default 0, date_from date,date_to date);
create table public.branch_daily_history(id uuid primary key default gen_random_uuid(),dealer_id uuid,branch_id uuid,day date,sales numeric,transactions integer,walkins integer,remarks text,batch_id uuid,payment_breakdown jsonb,unique(branch_id,day));
insert into public.profiles(id,dealer_id,branch_id,role,active,full_name) values('00000000-0000-0000-0000-000000000024','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','admin',true,'Synthetic Admin');
update public.profiles set salesperson_code='QA-PS' where id='00000000-0000-0000-0000-000000000022';
CREATE OR REPLACE FUNCTION public.history_ps_match(p_dealer uuid, p_branch uuid, p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_key text; v_match uuid; v_count integer;
begin
  v_key:=public.history_name_key(p_name);
  if v_key='' then return null; end if;
  select p.id into v_match from public.profiles p
  where p.dealer_id=p_dealer and p.branch_id=p_branch and p.role IN ('ps','ae')
    and public.history_name_key(p.full_name)=v_key
  order by p.active desc,p.created_at limit 1;
  if v_match is not null then return v_match; end if;

  v_key:=public.history_ps_alias_key(p_name);
  select count(*) into v_count from public.profiles p
  where p.dealer_id=p_dealer and p.branch_id=p_branch and p.role IN ('ps','ae')
    and public.history_ps_alias_key(p.full_name)=v_key;
  if v_count<>1 then return null; end if;
  select p.id into v_match from public.profiles p
  where p.dealer_id=p_dealer and p.branch_id=p_branch and p.role IN ('ps','ae')
    and public.history_ps_alias_key(p.full_name)=v_key;
  return v_match;
end;
$function$;
CREATE OR REPLACE FUNCTION public.import_products(p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_profile public.profiles;
  v_items integer;
  v_rows integer;
begin
  select * into v_profile from public.profiles where id = (select auth.uid()) and active;
  if v_profile.id is null or v_profile.role <> 'admin' then
    raise exception 'Only administrators can import products.';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'The import contains no products.';
  end if;
  if jsonb_array_length(p_items) > 5000 then
    raise exception 'Import at most 5000 products at a time.';
  end if;

  create temporary table tmp_import_products on commit drop as
  select distinct on (lower(public.normalize_barcode(x.barcode)))
    trim(x.brand) as brand,
    trim(x.description) as description,
    public.normalize_barcode(x.barcode) as barcode,
    nullif(trim(coalesce(x.category, '')), '') as category,
    nullif(trim(coalesce(x.sub_category, '')), '') as sub_category,
    x.srp as srp
  from jsonb_to_recordset(p_items) as x(brand text, description text, barcode text, category text, sub_category text, srp numeric)
  where trim(coalesce(x.brand, '')) <> ''
    and trim(coalesce(x.description, '')) <> ''
    and trim(coalesce(x.barcode, '')) <> ''
  order by lower(public.normalize_barcode(x.barcode));

  select count(*) into v_items from tmp_import_products;
  if v_items = 0 then
    raise exception 'No valid rows found. Each row needs brand, description and barcode.';
  end if;

  insert into public.products (dealer_id, branch_id, barcode, model_description, brand, category, sub_category, srp)
  select b.dealer_id, b.id, t.barcode, t.description, t.brand, t.category, t.sub_category, t.srp
  from public.branches b
  cross join tmp_import_products t
  where b.dealer_id = v_profile.dealer_id
  on conflict (branch_id, barcode) do update
    set model_description = excluded.model_description,
        brand = excluded.brand,
        category = coalesce(excluded.category, public.products.category),
        sub_category = coalesce(excluded.sub_category, public.products.sub_category),
        srp = coalesce(excluded.srp,public.products.srp),
        active = true,
        updated_at = now();
  get diagnostics v_rows = row_count;

  return jsonb_build_object('products', v_items, 'rows_written', v_rows);
end;
$function$;
CREATE OR REPLACE FUNCTION public.import_sales_history(p_batch uuid, p_label text, p_file text, p_sales jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_profile public.profiles;
  v_item jsonb;
  v_branch uuid;
  v_ps uuid;
  v_sale uuid;
  v_key text;
  v_sales integer := 0;
  v_skipped integer := 0;
  v_lines integer := 0;
  v_matched integer := 0;
  v_n integer;
begin
  select * into v_profile from public.profiles where id = (select auth.uid()) and active;
  if v_profile.id is null or v_profile.role <> 'admin' then
    raise exception 'Only administrators can import sales history.';
  end if;
  if p_batch is null or jsonb_typeof(p_sales) <> 'array' then
    raise exception 'Nothing to import.';
  end if;

  insert into public.sales_import_batches (id, dealer_id, label, source_file, created_by)
  values (p_batch, v_profile.dealer_id, coalesce(nullif(btrim(p_label), ''), 'Sales history'), p_file, v_profile.id)
  on conflict (id) do nothing;
  if not exists (select 1 from public.sales_import_batches where id = p_batch and dealer_id = v_profile.dealer_id) then
    raise exception 'Unknown import batch.';
  end if;

  insert into public.payment_modes (dealer_id, name, position)
  select v_profile.dealer_id, m.name,
         coalesce((select max(position) from public.payment_modes where dealer_id = v_profile.dealer_id), 0) + row_number() over (order by m.name)
  from (
    select distinct btrim(s ->> 'payment_mode') as name
    from jsonb_array_elements(p_sales) s
    where btrim(coalesce(s ->> 'payment_mode', '')) <> ''
  ) m
  where not exists (select 1 from public.payment_modes pm where pm.dealer_id = v_profile.dealer_id and lower(pm.name) = lower(m.name))
  on conflict do nothing;

  for v_item in select value from jsonb_array_elements(p_sales) loop
    v_branch := (v_item ->> 'branch_id')::uuid;
    if not exists (select 1 from public.branches b where b.id = v_branch and b.dealer_id = v_profile.dealer_id) then
      raise exception 'Unknown branch in the import.';
    end if;

    if nullif(btrim(v_item->>'salespersoncode'),'') is not null then
      select p.id into v_ps from public.profiles p
      where p.dealer_id=v_profile.dealer_id and p.branch_id=v_branch and p.role IN ('ps','ae')
        and p.salesperson_code=btrim(v_item->>'salespersoncode');
    else
      v_ps := public.history_ps_match(v_profile.dealer_id, v_branch, v_item ->> 'ps_name');
    end if;

    v_sale := null;
    insert into public.sales (dealer_id, branch_id, ps_id, ps_name, customer_name, invoice_number, sold_on, payment_mode, import_batch_id, salesperson_code)
    values (
      v_profile.dealer_id, v_branch, v_ps, nullif(btrim(v_item ->> 'ps_name'), ''),
      coalesce(nullif(btrim(v_item ->> 'customer'), ''), 'Walk-in customer'),
      btrim(v_item ->> 'invoice'), (v_item ->> 'sold_on')::date,
      nullif(btrim(v_item ->> 'payment_mode'), ''), p_batch, nullif(btrim(v_item->>'salespersoncode'),'')
    )
    on conflict (dealer_id, branch_id, invoice_number) do nothing
    returning id into v_sale;

    if v_sale is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;
    v_sales := v_sales + 1;
    if v_ps is not null then v_matched := v_matched + 1; end if;

    insert into public.sale_lines (dealer_id, branch_id, sale_id, barcode, model_description, brand, category, sub_category, srp, selling_price, quantity)
    select v_profile.dealer_id, v_branch, v_sale,
           public.normalize_barcode(l ->> 'barcode'),
           coalesce(nullif(btrim(l ->> 'description'), ''), 'Item'),
           coalesce(nullif(btrim(l ->> 'brand'), ''), 'Unknown'),
           nullif(btrim(l ->> 'category'), ''),
           nullif(btrim(l ->> 'sub_category'), ''),
           nullif(l ->> 'srp', '')::numeric,
           (l ->> 'price')::numeric,
           (l ->> 'qty')::integer
    from jsonb_array_elements(v_item -> 'lines') l;
    get diagnostics v_n = row_count;
    v_lines := v_lines + v_n;
  end loop;

  update public.sales_import_batches b set
    sales_count = (select count(*) from public.sales s where s.import_batch_id = b.id),
    lines_count = (select count(*) from public.sale_lines l join public.sales s on s.id = l.sale_id where s.import_batch_id = b.id),
    amount = (select coalesce(sum(l.selling_price * l.quantity), 0) from public.sale_lines l join public.sales s on s.id = l.sale_id where s.import_batch_id = b.id),
    date_from = (select min(s.sold_on) from public.sales s where s.import_batch_id = b.id),
    date_to = (select max(s.sold_on) from public.sales s where s.import_batch_id = b.id)
  where b.id = p_batch;

  return jsonb_build_object('sales', v_sales, 'lines', v_lines, 'skipped_existing', v_skipped, 'matched_ps', v_matched);
end;
$function$;
CREATE OR REPLACE FUNCTION public.import_unified_sales_history(p_batch uuid, p_label text, p_file text, p_sales jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_result jsonb;v_dealer uuid;v_matched integer;
begin
 select dealer_id into v_dealer from public.profiles where id=auth.uid() and active and role='admin';
 if v_dealer is null then raise exception 'Only administrators can import sales history.';end if;
 if p_sales is null or jsonb_typeof(p_sales)<>'array' then raise exception 'Sales must be an array.';end if;
 if jsonb_array_length(p_sales)=0 or jsonb_array_length(p_sales)>200 then raise exception 'Import 1-200 invoices per step.';end if;
 v_result:=public.import_sales_history(p_batch,p_label,p_file,p_sales);
 select count(*) into v_matched from public.sales where import_batch_id=p_batch and dealer_id=v_dealer and ps_id is not null;
 return v_result||jsonb_build_object('batch_matched_ps',v_matched,'salesperson_codes_preserved',true);
end$function$;
CREATE OR REPLACE FUNCTION public.import_daily_history(p_batch uuid, p_label text, p_file text, p_branch uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_profile public.profiles;
  v_inserted integer;
  v_total integer;
begin
  select * into v_profile from public.profiles where id = (select auth.uid()) and active;
  if v_profile.id is null or v_profile.role <> 'admin' then
    raise exception 'Only administrators can import daily history.';
  end if;
  if p_batch is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Nothing to import.';
  end if;
  if not exists (select 1 from public.branches b where b.id = p_branch and b.dealer_id = v_profile.dealer_id) then
    raise exception 'Unknown branch.';
  end if;

  insert into public.sales_import_batches (id, dealer_id, label, source_file, created_by, kind)
  values (p_batch, v_profile.dealer_id, coalesce(nullif(btrim(p_label), ''), 'Daily history'), p_file, v_profile.id, 'daily')
  on conflict (id) do nothing;
  if not exists (select 1 from public.sales_import_batches where id = p_batch and dealer_id = v_profile.dealer_id and kind = 'daily') then
    raise exception 'Unknown import batch.';
  end if;

  v_total := jsonb_array_length(p_rows);
  insert into public.branch_daily_history (dealer_id, branch_id, day, sales, transactions, walkins, remarks, batch_id)
  select v_profile.dealer_id, p_branch, (r ->> 'day')::date,
         greatest(coalesce((r ->> 'sales')::numeric, 0), 0),
         greatest(coalesce((r ->> 'transactions')::integer, 0), 0),
         nullif(r ->> 'walkins', '')::integer,
         nullif(btrim(r ->> 'remarks'), ''),
         p_batch
  from jsonb_array_elements(p_rows) r
  on conflict (branch_id, day) do nothing;
  get diagnostics v_inserted = row_count;

  update public.sales_import_batches b set
    sales_count = (select count(*) from public.branch_daily_history h where h.batch_id = b.id),
    lines_count = 0,
    amount = (select coalesce(sum(h.sales), 0) from public.branch_daily_history h where h.batch_id = b.id),
    date_from = (select min(h.day) from public.branch_daily_history h where h.batch_id = b.id),
    date_to = (select max(h.day) from public.branch_daily_history h where h.batch_id = b.id)
  where b.id = p_batch;

  return jsonb_build_object('days', v_inserted, 'skipped_existing', v_total - v_inserted);
end;
$function$;
CREATE OR REPLACE FUNCTION public.import_daily_history_with_payments(p_batch uuid, p_label text, p_file text, p_branch uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_profile public.profiles;
  v_row jsonb;
  v_item record;
  v_sum numeric;
  v_result jsonb;
  v_updated integer;
  v_requested integer := 0;
begin
  select * into v_profile from public.profiles where id = (select auth.uid()) and active;
  if v_profile.id is null or v_profile.role <> 'admin' then
    raise exception 'Only administrators can import daily history.';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Nothing to import.';
  end if;
  if not exists (select 1 from public.branches where id = p_branch and dealer_id = v_profile.dealer_id) then
    raise exception 'Unknown branch.';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) loop
    if not (v_row ? 'payment_breakdown') then continue; end if;
    if jsonb_typeof(v_row -> 'payment_breakdown') <> 'object'
       or (select count(*) from jsonb_object_keys(v_row -> 'payment_breakdown')) <> 9 then
      raise exception 'Payment breakdown must contain all nine monitoring channels.';
    end if;
    v_sum := 0;
    for v_item in select key, value from jsonb_each(v_row -> 'payment_breakdown') loop
      if v_item.key not in ('Store Operations','Corporate','Sub Dealer','Non-Store','Home Credit','Credit Card','Deferred','Goldmine','Techzone')
         or jsonb_typeof(v_item.value) <> 'number' then
        raise exception 'Invalid monitoring payment channel.';
      end if;
      if v_item.value::text::numeric < 0 then raise exception 'Payment amounts cannot be negative.'; end if;
      v_sum := v_sum + v_item.value::text::numeric;
    end loop;
    if v_row ->> 'sales' is null or abs(v_sum - (v_row ->> 'sales')::numeric) >= 0.01 then
      raise exception 'Payment breakdown does not match daily sales.';
    end if;
    v_requested := v_requested + 1;
  end loop;
  v_result := public.import_daily_history(p_batch, p_label, p_file, p_branch, p_rows);
  -- Re-imports may fill missing channel data, but never replace saved totals or an existing breakdown.
  update public.branch_daily_history h
  set payment_breakdown = r -> 'payment_breakdown'
  from jsonb_array_elements(p_rows) r
  where h.branch_id = p_branch and h.dealer_id = v_profile.dealer_id
    and h.day = (r ->> 'day')::date and r ? 'payment_breakdown'
    and h.payment_breakdown is null
    and h.sales = round((r ->> 'sales')::numeric, 2)
    and h.transactions = (r ->> 'transactions')::integer;
  get diagnostics v_updated = row_count;
  return v_result || jsonb_build_object('payment_days', v_updated, 'payment_skipped', v_requested - v_updated);
end;
$function$;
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
      and (coalesce(nullif(btrim(x.brand),''),nullif(btrim(p.brand),'')) is null
        or coalesce(nullif(btrim(x.description),''),nullif(btrim(p.model_description),'')) is null)
  ) then raise exception 'New catalog items require brand and description. Missing values remain blank in review; correct their sources first.'; end if;

  insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
  select b.dealer_id,b.id,public.normalize_barcode(x.barcode),
    coalesce(nullif(btrim(x.brand),''),p.brand),
    coalesce(nullif(btrim(x.description),''),p.model_description),
    nullif(btrim(x.category),''),
    nullif(btrim(x.sub_category),''),
    x.srp
  from public.branches b cross join jsonb_to_recordset(p_items)
    x(barcode text,brand text,description text,category text,sub_category text,srp numeric)
  left join public.products p on p.branch_id=b.id and p.barcode=public.normalize_barcode(x.barcode)
  where b.dealer_id=v_profile.dealer_id
  on conflict(branch_id,barcode) do update set
    brand=excluded.brand,model_description=excluded.model_description,
    category=coalesce(excluded.category,public.products.category),
    sub_category=coalesce(excluded.sub_category,public.products.sub_category),
    srp=coalesce(excluded.srp,public.products.srp),active=true,updated_at=now();
  get diagnostics v_rows=row_count;
  v_count:=jsonb_array_length(p_items);
  return jsonb_build_object('products',v_count,'rows_written',v_rows);
end;
$function$;
CREATE OR REPLACE FUNCTION public.delete_sales_import(p_batch uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_profile public.profiles;
  v_sales integer := 0;
  v_lines integer := 0;
  v_days integer := 0;
begin
  select * into v_profile from public.profiles where id = (select auth.uid()) and active;
  if v_profile.id is null or v_profile.role <> 'admin' then
    raise exception 'Only administrators can remove an import.';
  end if;
  if not exists (select 1 from public.sales_import_batches where id = p_batch and dealer_id = v_profile.dealer_id) then
    raise exception 'Import not found.';
  end if;

  delete from public.branch_daily_history where batch_id = p_batch;
  get diagnostics v_days = row_count;
  delete from public.notifications where sale_id in (select id from public.sales where import_batch_id = p_batch);
  delete from public.sale_edit_history where sale_id in (select id from public.sales where import_batch_id = p_batch);
  delete from public.sale_lines where sale_id in (select id from public.sales where import_batch_id = p_batch);
  get diagnostics v_lines = row_count;
  delete from public.sales where import_batch_id = p_batch;
  get diagnostics v_sales = row_count;
  delete from public.sales_import_batches where id = p_batch;

  return jsonb_build_object('sales', v_sales, 'lines', v_lines, 'days', v_days);
end;
$function$;
