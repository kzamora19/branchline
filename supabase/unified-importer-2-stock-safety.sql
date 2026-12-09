-- Unified Importer 2.0 candidate. Apply only after isolated testing and release approval.
-- Requires the existing inventory writers, reference quantities and durable import plan.
-- No schema data rewrite. CREATE OR REPLACE retains existing function signatures/grants.
begin;
CREATE OR REPLACE FUNCTION public.import_inventory(p_branch uuid, p_reported_at timestamp with time zone, p_files text, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_id uuid; v_dealer uuid; v_items jsonb; v_units jsonb; v_admin boolean;
begin
  if not public.can_manage_inventory(p_branch) then raise exception 'Inventory import is not permitted for this branch.'; end if;
  perform public.inventory_lock(p_branch); select public.is_dealer_admin(dealer_id) into v_admin from public.branches where id=p_branch;
  if p_reported_at is null or p_reported_at>now()+interval '5 minutes' then raise exception 'A valid report date/time is required.'; end if;
  if exists (select 1 from public.inventory_snapshots where branch_id=p_branch and reported_at>=p_reported_at) then
    raise exception 'A snapshot at this time or later already exists for this branch. Use a newer complete stock report.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'The stock report must be an array.'; end if;
  if jsonb_array_length(p_items)=0 then raise exception 'The stock report is empty.'; end if;
  perform public.inventory_validate_source_branch(p_branch,p_items);
  if nullif(trim(p_files),'') is null then raise exception 'Report file names are required.'; end if;
  if exists(select 1 from public.inventory_transfers where status='transit' and (from_branch=p_branch or to_branch=p_branch)) then
    raise exception 'Resolve this branch''s in-transit transfers before importing a replacement snapshot, to avoid double counting.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x where jsonb_typeof(x)<>'object'
    or nullif(public.normalize_barcode(x->>'barcode'),'') is null
    or nullif(trim(x->>'description'),'') is null
    or jsonb_typeof(x->'quantity') is distinct from 'number'
    or jsonb_typeof(coalesce(x->'serials','[]')) is distinct from 'array') then
    raise exception 'Each stock item needs a barcode, description, numeric quantity and serial array.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x
    where (x->>'quantity')::numeric<0 or (x->>'quantity')::numeric>2147483647
      or trunc((x->>'quantity')::numeric)<>(x->>'quantity')::numeric) then
    raise exception 'Stock quantities must be non-negative whole numbers.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by public.normalize_barcode(x->>'barcode') having count(*)>1) then
    raise exception 'Duplicate product barcodes in inventory import.';
  end if;

  -- Normalize once and retain existing metadata where the report has no classification.
  select jsonb_agg(jsonb_build_object(
    'barcode',public.normalize_barcode(x->>'barcode'),'description',trim(x->>'description'),
    'quantity',(x->>'quantity')::integer,
    'brand',coalesce(p.brand,'Unclassified'),
    'category',case when v_admin then coalesce(nullif(trim(x->>'category'),''),p.category) else p.category end,
    'sub_category',case when v_admin then coalesce(nullif(trim(x->>'sub_category'),''),p.sub_category) else p.sub_category end,
    'srp',case when p.id is null then nullif(trim(x->>'srp'),'')::numeric
      when p.srp is null and not v_admin then null
      else coalesce(nullif(trim(x->>'srp'),'')::numeric,p.srp) end,
    'serialized',coalesce((x->>'serialized')::boolean,jsonb_array_length(coalesce(x->'serials','[]'))>0)
      or coalesce(s.serialized,false),
    'serials',coalesce(x->'serials','[]')
  )) into v_items
  from jsonb_array_elements(p_items) x
  left join public.products p on p.branch_id=p_branch and p.barcode=public.normalize_barcode(x->>'barcode')
  left join public.inventory_stock s on s.branch_id=p_branch and s.barcode=public.normalize_barcode(x->>'barcode');
  if exists(select 1 from jsonb_to_recordset(v_items) as i(quantity integer,serialized boolean,serials jsonb)
    where (i.serialized and jsonb_array_length(i.serials)<>i.quantity)
      or (not i.serialized and jsonb_array_length(i.serials)<>0)) then
    raise exception 'Serial count must match quantity for each serialized barcode.';
  end if;
  if exists(select 1 from jsonb_array_elements(v_items) i cross join lateral jsonb_array_elements(i->'serials') u
    where jsonb_typeof(u)<>'object' or nullif(trim(u->>'serial'),'') is null
      or nullif(u->>'received_on','')::date is null
      or (u->>'received_on')::date>(p_reported_at at time zone 'Asia/Manila')::date) then
    raise exception 'Each serial needs a nonblank value and a valid received date no later than the report.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('barcode',i->>'barcode','serial',trim(u->>'serial'),
    'received_on',(u->>'received_on')::date)),'[]') into v_units
    from jsonb_array_elements(v_items) i cross join lateral jsonb_array_elements(i->'serials') u;
  if exists(select 1 from jsonb_to_recordset(v_units) as u(barcode text,serial text)
    group by u.barcode,lower(u.serial) having count(*)>1) then
    raise exception 'Duplicate serial within the same barcode.';
  end if;

  select dealer_id into v_dealer from public.branches where id=p_branch;
  insert into public.inventory_snapshots(branch_id,imported_by,reported_at,files,products,quantity)
    values(p_branch,auth.uid(),p_reported_at,p_files,jsonb_array_length(v_items),0) returning id into v_id;

  -- Stock reports are not catalog corrections. Insert absent rows only; do
  -- not update an existing product or any historical sales line.
  insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
    select b.dealer_id,b.id,i.barcode,'Unclassified',i.description,null,null,null
    from public.branches b cross join jsonb_to_recordset(v_items)
      as i(barcode text,description text)
    where b.dealer_id=v_dealer
    on conflict(branch_id,barcode) do nothing;
  if exists(select 1 from jsonb_to_recordset(v_items) i(barcode text,quantity integer)
    join public.products p on p.branch_id=p_branch and p.barcode=i.barcode
    where i.quantity>0 and not coalesce(p.active,false)) then
    raise exception 'Positive stock for an inactive product requires separate catalog review.';
  end if;

  update public.inventory_stock s set quantity=0,snapshot_id=v_id
    where s.branch_id=p_branch and not exists(select 1 from public.products p
      where p.branch_id=p_branch and p.barcode=s.barcode and p.active);
  insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
    select p_branch,p.barcode,coalesce(i.quantity,0),coalesce(i.serialized,(select old.serialized from public.inventory_stock old where old.branch_id=p_branch and old.barcode=p.barcode),false),v_id
    from public.products p left join jsonb_to_recordset(v_items)
      as i(barcode text,quantity integer,serialized boolean) on i.barcode=p.barcode
    where p.branch_id=p_branch and p.active
    on conflict(branch_id,barcode) do update set quantity=excluded.quantity,
      serialized=case when excluded.quantity=0 then inventory_stock.serialized or excluded.serialized else excluded.serialized end,
      snapshot_id=v_id;
  update public.inventory_serials set status='absent' where branch_id=p_branch;
  delete from public.inventory_serials s using jsonb_to_recordset(v_units) as u(barcode text,serial text)
    where s.branch_id=p_branch and s.barcode=u.barcode and lower(trim(s.serial))=lower(u.serial);
  insert into public.inventory_serials(branch_id,barcode,serial,received_on,status)
    select p_branch,u.barcode,u.serial,u.received_on,'available'
    from jsonb_to_recordset(v_units) as u(barcode text,serial text,received_on date);
  update public.inventory_sale_allocations set snapshot_id=v_id,base_quantity=quantity,base_serials=serials where branch_id=p_branch;
  update public.inventory_snapshots set quantity=(select sum(quantity) from public.inventory_stock where branch_id=p_branch) where id=v_id;
  insert into public.inventory_events(branch_id,actor_id,kind,note) values(p_branch,auth.uid(),'snapshot',p_files);
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.import_unified_inventory(p_branch uuid, p_reported_at timestamp with time zone, p_files text, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_id uuid; v_dealer uuid; v_items jsonb; v_units jsonb; v_admin boolean;
begin
  if not public.can_manage_inventory(p_branch) then raise exception 'Inventory import is not permitted for this branch.'; end if;
  perform public.inventory_lock(p_branch); select public.is_dealer_admin(dealer_id) into v_admin from public.branches where id=p_branch;
  if p_reported_at is null or p_reported_at>now()+interval '5 minutes' then raise exception 'A valid report date/time is required.'; end if;
  -- Check under the same lock used to apply stock changes.
  if exists (
    select 1 from public.inventory_snapshots
    where branch_id = p_branch and reported_at >= p_reported_at
  ) then
    raise exception 'A snapshot at this time or later already exists for this branch. Use a newer complete stock report.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'The stock report must be an array.'; end if;
  if jsonb_array_length(p_items)=0 then raise exception 'The stock report is empty.'; end if;
  perform public.inventory_validate_source_branch(p_branch,p_items);
  if nullif(trim(p_files),'') is null then raise exception 'Report file names are required.'; end if;
  if exists(select 1 from public.inventory_transfers where status='transit' and (from_branch=p_branch or to_branch=p_branch)) then
    raise exception 'Resolve this branch''s in-transit transfers before importing a replacement snapshot, to avoid double counting.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x where jsonb_typeof(x)<>'object'
    or nullif(public.normalize_barcode(x->>'barcode'),'') is null
    or nullif(trim(x->>'description'),'') is null
    or jsonb_typeof(x->'quantity') is distinct from 'number'
    or jsonb_typeof(coalesce(x->'serials','[]')) is distinct from 'array') then
    raise exception 'Each stock item needs a barcode, description, numeric quantity and serial array.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x
    where (x->>'quantity')::numeric<0 or (x->>'quantity')::numeric>2147483647
      or trunc((x->>'quantity')::numeric)<>(x->>'quantity')::numeric) then
    raise exception 'Stock quantities must be non-negative whole numbers.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by public.normalize_barcode(x->>'barcode') having count(*)>1) then
    raise exception 'Duplicate product barcodes in inventory import.';
  end if;

  -- Normalize once and retain existing metadata where the report has no classification.
  select jsonb_agg(jsonb_build_object(
    'barcode',public.normalize_barcode(x->>'barcode'),'description',trim(x->>'description'),
    'quantity',(x->>'quantity')::integer,
    'brand',coalesce(p.brand,'Unclassified'),
    'category',case when v_admin then coalesce(nullif(trim(x->>'category'),''),p.category) else p.category end,
    'sub_category',case when v_admin then coalesce(nullif(trim(x->>'sub_category'),''),p.sub_category) else p.sub_category end,
    'srp',case when p.id is null then nullif(trim(x->>'srp'),'')::numeric
      when p.srp is null and not v_admin then null
      else coalesce(nullif(trim(x->>'srp'),'')::numeric,p.srp) end,
    'serialized',coalesce((x->>'serialized')::boolean,jsonb_array_length(coalesce(x->'serials','[]'))>0)
      or coalesce(s.serialized,false),
    'serials',coalesce(x->'serials','[]')
  )) into v_items
  from jsonb_array_elements(p_items) x
  left join public.products p on p.branch_id=p_branch and p.barcode=public.normalize_barcode(x->>'barcode')
  left join public.inventory_stock s on s.branch_id=p_branch and s.barcode=public.normalize_barcode(x->>'barcode');
  if exists(select 1 from jsonb_to_recordset(v_items) as i(quantity integer,serialized boolean,serials jsonb)
    where (i.serialized and jsonb_array_length(i.serials)<>i.quantity)
      or (not i.serialized and jsonb_array_length(i.serials)<>0)) then
    raise exception 'Serial count must match quantity for each serialized barcode.';
  end if;
  if exists(select 1 from jsonb_array_elements(v_items) i cross join lateral jsonb_array_elements(i->'serials') u
    where jsonb_typeof(u)<>'object' or nullif(trim(u->>'serial'),'') is null
      or nullif(u->>'received_on','')::date is null
      or (u->>'received_on')::date>(p_reported_at at time zone 'Asia/Manila')::date) then
    raise exception 'Each serial needs a nonblank value and a valid received date no later than the report.';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('barcode',i->>'barcode','serial',trim(u->>'serial'),
    'received_on',(u->>'received_on')::date)),'[]') into v_units
    from jsonb_array_elements(v_items) i cross join lateral jsonb_array_elements(i->'serials') u;
  if exists(select 1 from jsonb_to_recordset(v_units) as u(barcode text,serial text)
    group by u.barcode,lower(u.serial) having count(*)>1) then
    raise exception 'Duplicate serial within the same barcode.';
  end if;

  select dealer_id into v_dealer from public.branches where id=p_branch;
  insert into public.inventory_snapshots(branch_id,imported_by,reported_at,files,products,quantity)
    values(p_branch,auth.uid(),p_reported_at,p_files,jsonb_array_length(v_items),0) returning id into v_id;

  -- Stock reports are not catalog corrections. Insert absent rows only; do
  -- not update an existing product or any historical sales line.
  insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
    select b.dealer_id,b.id,i.barcode,'Unclassified',i.description,null,null,null
    from public.branches b cross join jsonb_to_recordset(v_items)
      as i(barcode text,description text)
    where b.dealer_id=v_dealer
    on conflict(branch_id,barcode) do nothing;
  if exists(select 1 from jsonb_to_recordset(v_items) i(barcode text,quantity integer)
    join public.products p on p.branch_id=p_branch and p.barcode=i.barcode
    where i.quantity>0 and not coalesce(p.active,false)) then
    raise exception 'Positive stock for an inactive product requires separate catalog review.';
  end if;

  update public.inventory_stock s set quantity=0,snapshot_id=v_id
    where s.branch_id=p_branch and not exists(select 1 from public.products p
      where p.branch_id=p_branch and p.barcode=s.barcode and p.active);
  insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
    select p_branch,p.barcode,coalesce(i.quantity,0),coalesce(i.serialized,(select old.serialized from public.inventory_stock old where old.branch_id=p_branch and old.barcode=p.barcode),false),v_id
    from public.products p left join jsonb_to_recordset(v_items)
      as i(barcode text,quantity integer,serialized boolean) on i.barcode=p.barcode
    where p.branch_id=p_branch and p.active
    on conflict(branch_id,barcode) do update set quantity=excluded.quantity,
      serialized=case when excluded.quantity=0 then inventory_stock.serialized or excluded.serialized else excluded.serialized end,
      snapshot_id=v_id;
  update public.inventory_serials set status='absent' where branch_id=p_branch;
  delete from public.inventory_serials s using jsonb_to_recordset(v_units) as u(barcode text,serial text)
    where s.branch_id=p_branch and s.barcode=u.barcode and lower(trim(s.serial))=lower(u.serial);
  insert into public.inventory_serials(branch_id,barcode,serial,received_on,status)
    select p_branch,u.barcode,u.serial,u.received_on,'available'
    from jsonb_to_recordset(v_units) as u(barcode text,serial text,received_on date);
  update public.inventory_sale_allocations set snapshot_id=v_id,base_quantity=quantity,base_serials=serials where branch_id=p_branch;
  update public.inventory_snapshots set quantity=(select sum(quantity) from public.inventory_stock where branch_id=p_branch) where id=v_id;
  insert into public.inventory_events(branch_id,actor_id,kind,note) values(p_branch,auth.uid(),'snapshot',p_files);
  return v_id;
end;
$function$;
-- Inventory quantity reports provide product identity, not authority to replace
-- existing names, classifications, prices, status or historical transaction fields.
create or replace function public.branchline_add_inventory_catalog(p_items jsonb)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare a public.profiles%rowtype; n integer;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if auth.uid() is null or not found or a.role<>'admin' or not coalesce(public.is_dealer_admin(a.dealer_id),false) then
  raise exception using errcode='42501',message='Active dealer administrator required';
 end if;
 if jsonb_typeof(p_items) is distinct from 'array' then raise exception using errcode='22023',message='Product array required';end if;
 if jsonb_array_length(p_items) not between 1 and 200 then raise exception using errcode='22023',message='Import 1–200 products per step';end if;
 if exists(select 1 from jsonb_array_elements(p_items) x where jsonb_typeof(x) is distinct from 'object'
    or coalesce(public.normalize_barcode(x->>'barcode'),'') !~ '^[A-Za-z0-9-]{1,64}$'
    or nullif(btrim(x->>'description'),'') is null)
    or exists(select 1 from jsonb_array_elements(p_items) x group by public.normalize_barcode(x->>'barcode') having count(*)>1)
 then raise exception using errcode='22023',message='Invalid or duplicate product identity';end if;
 insert into public.products(dealer_id,branch_id,barcode,brand,model_description,category,sub_category,srp)
 select b.dealer_id,b.id,public.normalize_barcode(x->>'barcode'),'Unclassified',upper(btrim(x->>'description')),null,null,null
 from public.branches b cross join jsonb_array_elements(p_items) x
 where b.dealer_id=a.dealer_id
 on conflict(branch_id,barcode) do nothing;
 get diagnostics n=row_count;
 return jsonb_build_object('products',jsonb_array_length(p_items),'rows_added',n);
end $function$;
revoke all on function public.branchline_add_inventory_catalog(jsonb) from public,anon;
grant execute on function public.branchline_add_inventory_catalog(jsonb) to authenticated;
create or replace function public.branchline_import_plan_step(p_plan uuid,p_index integer,p_operation text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare a public.profiles%rowtype; p branchline_private.import_recovery_plans%rowtype;
 r branchline_private.import_recovery_steps%rowtype; h bytea; sig text; n integer;
 batch uuid; snapshot uuid; branch uuid; result jsonb; count_key text; expected_kind text;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if auth.uid() is null or not found then raise exception using errcode='42501',message='Active account required';end if;
 select * into p from branchline_private.import_recovery_plans where id=p_plan and actor_id=a.id and dealer_id=a.dealer_id and actor_role=a.role for update;
 if not found then raise exception using errcode='42501',message='Import plan not available to this account';end if;
 if p_index is null or p_index<0 or p_index>=p.total_steps or jsonb_typeof(p_payload) is distinct from 'object' then raise exception using errcode='22023',message='Invalid import step';end if;
 sig:=case p_operation
 when 'import_products' then 'public.import_products(jsonb)'
 when 'import_unified_products' then 'public.import_unified_products(jsonb)'
 when 'import_sales_history' then 'public.import_sales_history(uuid,text,text,jsonb)'
 when 'import_unified_sales_history' then 'public.import_unified_sales_history(uuid,text,text,jsonb)'
 when 'import_daily_history' then 'public.import_daily_history(uuid,text,text,uuid,jsonb)'
 when 'import_daily_history_with_payments' then 'public.import_daily_history_with_payments(uuid,text,text,uuid,jsonb)'
 when 'import_unified_inventory' then 'public.branchline_import_inventory_once(text,jsonb)'
 when 'import_ptg_location_quantities' then 'public.import_ptg_location_quantities(timestamptz,jsonb)'
 when 'branchline_add_inventory_catalog' then 'public.branchline_add_inventory_catalog(jsonb)'
 else null end;
 if sig is null or to_regprocedure(sig) is null or not coalesce(has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE'),false) then raise exception using errcode='42501',message='Import operation unavailable';end if;
 if p_operation='import_unified_inventory' then
  branch:=(p_payload->>'p_branch')::uuid;
  if branch is null or not exists(select 1 from public.branches where id=branch and dealer_id=a.dealer_id) or not coalesce(public.can_manage_inventory(branch),false) then raise exception using errcode='42501',message='Inventory branch access required';end if;
 else
  if a.role<>'admin' or not coalesce(public.is_dealer_admin(a.dealer_id),false) then raise exception using errcode='42501',message='Administrator required';end if;
 end if;
 if p_operation in ('import_sales_history','import_unified_sales_history','import_daily_history','import_daily_history_with_payments') then
  batch:=(p_payload->>'p_batch')::uuid;
  expected_kind:=case when p_operation in ('import_daily_history','import_daily_history_with_payments') then 'daily' else 'sales' end;
  if batch is null then raise exception using errcode='22023',message='Import batch required';end if;
 end if;
 h:=sha256(convert_to(jsonb_build_array(p_operation,p_payload)::text,'UTF8'));
 select * into r from branchline_private.import_recovery_steps where plan_id=p.id and step_index=p_index;
 if found then
  if r.operation is distinct from p_operation or r.request_hash is distinct from h then raise exception using errcode='22023',message='Reviewed import step differs from committed receipt';end if;
  if r.batch_id is not null and not exists(select 1 from public.sales_import_batches b where b.id=r.batch_id and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception using errcode='P0001',message='Original import batch was removed; reconcile and start a separately reviewed import';end if;
  if r.snapshot_id is not null and not exists(select 1 from public.inventory_snapshots s where s.id=r.snapshot_id and s.branch_id=branch) then raise exception using errcode='P0001',message='Original snapshot receipt requires reconciliation';end if;
  return r.result;
 end if;
 select count(*) into n from branchline_private.import_recovery_steps where plan_id=p.id;
 if p_index<>n then raise exception using errcode='22023',message='Recover preceding steps in order before continuing';end if;
 if batch is not null and exists(select 1 from branchline_private.import_recovery_steps where plan_id=p.id and batch_id=batch) and not exists(select 1 from public.sales_import_batches b where b.id=batch and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception using errcode='P0001',message='Original import batch was removed; reconcile before continuing';end if;
 case p_operation
 when 'import_products' then result:=public.import_products(p_payload->'p_items');count_key:='products';
 when 'import_unified_products' then result:=public.import_unified_products(p_payload->'p_items');count_key:='products';
 when 'import_sales_history' then result:=public.import_sales_history(batch,p_payload->>'p_label',p_payload->>'p_file',p_payload->'p_sales');count_key:='sales';
 when 'import_unified_sales_history' then result:=public.import_unified_sales_history(batch,p_payload->>'p_label',p_payload->>'p_file',p_payload->'p_sales');count_key:='sales';
 when 'import_daily_history' then result:=public.import_daily_history(batch,p_payload->>'p_label',p_payload->>'p_file',(p_payload->>'p_branch')::uuid,p_payload->'p_rows');count_key:='days';
 when 'import_daily_history_with_payments' then result:=public.import_daily_history_with_payments(batch,p_payload->>'p_label',p_payload->>'p_file',(p_payload->>'p_branch')::uuid,p_payload->'p_rows');count_key:='days';
 when 'import_unified_inventory' then snapshot:=public.branchline_import_inventory_once('import_unified_inventory',p_payload);result:=to_jsonb(snapshot);
 when 'import_ptg_location_quantities' then result:=jsonb_build_object('locations',public.import_ptg_location_quantities((p_payload->>'p_reported_at')::timestamptz,p_payload->'p_locations'));count_key:='locations';
 when 'branchline_add_inventory_catalog' then result:=public.branchline_add_inventory_catalog(p_payload->'p_items');count_key:='products';
 end case;
 if count_key is not null and (jsonb_typeof(result->count_key) is distinct from 'number' or (result->>count_key)::numeric<0 or trunc((result->>count_key)::numeric)<>(result->>count_key)::numeric) then raise exception 'Invalid import writer receipt';end if;
 if count_key is null and snapshot is null then raise exception 'Invalid inventory receipt';end if;
 if batch is not null and not exists(select 1 from public.sales_import_batches b where b.id=batch and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception 'Import writer returned no valid batch';end if;
 insert into branchline_private.import_recovery_steps(plan_id,step_index,operation,request_hash,batch_id,snapshot_id,result)
 values(p.id,p_index,p_operation,h,batch,snapshot,result);
 return result;
end $function$;
revoke all on function public.branchline_begin_import_plan(text,integer,boolean),public.branchline_import_plan_step(uuid,integer,text,jsonb) from public,anon;
grant execute on function public.branchline_begin_import_plan(text,integer,boolean),public.branchline_import_plan_step(uuid,integer,text,jsonb) to authenticated;

-- Independently versioned capability: the client must not use this route on
-- an older server where the stock writer still changes historical metadata.
create or replace function public.branchline_unified_inventory_v2_capability()
returns jsonb language plpgsql security invoker set search_path='' as $function$
begin
 if (public.unified_import_capabilities()->>'version')::int<>1 then raise exception 'Unified import unavailable';end if;
 return jsonb_build_object('version',2,'catalog_insert_only',true,'reference_receipts',true);
end $function$;
revoke all on function public.branchline_unified_inventory_v2_capability() from public,anon;
grant execute on function public.branchline_unified_inventory_v2_capability() to authenticated;
commit;
