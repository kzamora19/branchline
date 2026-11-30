-- Disposable CI-only schema, no customer or production records.
\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema branchline_private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated,service_role;
grant execute on function auth.uid() to authenticated,service_role;
create table public.dealers(id uuid primary key);
create table public.branches(id uuid primary key,dealer_id uuid not null references public.dealers(id),code text);
create table public.profiles(id uuid primary key,dealer_id uuid not null,branch_id uuid,role text,active boolean);
create table public.products(id uuid primary key default gen_random_uuid(),dealer_id uuid,branch_id uuid,barcode text,active boolean,srp numeric);
create table public.sales(id uuid primary key default gen_random_uuid(),branch_id uuid,dealer_id uuid,ps_id uuid,invoice_number text,sold_on date);
create table public.reviewed_promotions(id uuid primary key default gen_random_uuid(),dealer_id uuid,branch_id uuid,barcode text,description text,valid_from date,valid_to date,price_conflict boolean,source_name text,source_page int,source_excerpt text,components jsonb,reviewed_by uuid,memo_srp numeric,tag_price numeric,revoked_at timestamptz,revoked_by uuid);
create table public.sale_promotion_groups(id uuid primary key default gen_random_uuid(),sale_id uuid references public.sales(id),promotion_id uuid references public.reviewed_promotions(id),barcode text,description text,bundle_total numeric,source_snapshot jsonb);
create function public.can_manage_branch(p_branch_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and role='manager' and branch_id=p_branch_id)$$;
create function public.can_access_branch(p_branch_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and branch_id=p_branch_id)$$;
create function public.is_dealer_member(p_dealer_id uuid) returns boolean language sql stable as $$select exists(select 1 from public.profiles where id=auth.uid() and active and dealer_id=p_dealer_id)$$;
create function public.inventory_lock(p_branch uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtextextended(p_branch::text,0))$$;
create function public.normalize_barcode(p text) returns text language sql immutable as $$select case when btrim(p)~'^[0-9]{1,7}$' then lpad(btrim(p),8,'0') else btrim(p) end$$;
grant select on public.profiles,public.branches,public.products,public.sales to authenticated,service_role;
alter table public.sales enable row level security;
create policy sales_read on public.sales for select to authenticated using(public.can_access_branch(branch_id));
-- Run the actual deployed bundle, sale, serial and delivery writers in an isolated synthetic schema.
alter table public.sales add column created_at timestamptz not null default now(),add column city text,add column barangay text;
create table public.sale_lines(id uuid primary key default gen_random_uuid(),sale_id uuid references public.sales(id),barcode text,quantity integer,selling_price numeric,srp numeric);
create table public.sale_promotion_lines(group_id uuid references public.sale_promotion_groups(id),sale_id uuid references public.sales(id),line_id uuid references public.sale_lines(id),component_id text,free boolean);
create table public.sales_returns(source_sale_id uuid,return_sale_id uuid);
create table public.sale_edit_history(id uuid primary key default gen_random_uuid(),sale_id uuid,previous_values jsonb);
create table public.sale_serials(sale_id uuid,position int);
create function public.can_edit_branch_sale(p_branch uuid,p_created timestamptz) returns boolean language sql stable as $$select public.can_manage_branch(p_branch)$$;
-- Disposable schema for the actual deployed sale writer chain.
alter table public.products add column model_description text,add column brand text,add column category text,add column sub_category text;
alter table public.profiles add column full_name text,add column login_id text;
alter table public.sales add column customer_name text,add column payment_mode text,add column fulfillment_method text,add column updated_at timestamptz;
alter table public.sale_lines add column dealer_id uuid,add column branch_id uuid,add column model_description text,add column brand text,add column category text,add column sub_category text;
alter table public.sale_serials add column dealer_id uuid,add column branch_id uuid,add column barcode text,add column serial text;
alter table public.sale_edit_history add column dealer_id uuid,add column branch_id uuid,add column edited_by uuid;
alter table public.sales_returns add column id uuid primary key default gen_random_uuid();
create table public.sales_return_lines(return_id uuid,source_line_id uuid,serials jsonb);
create table public.payment_modes(dealer_id uuid,name text);
create table public.notifications(dealer_id uuid,branch_id uuid,recipient_id uuid,sale_id uuid,message text);
create table public.manager_branches(dealer_id uuid,branch_id uuid,manager_id uuid);
create table public.sale_delivery_guaranties(sale_id uuid primary key,amount numeric);
create table public.inventory_snapshots(id uuid primary key,imported_at timestamptz);
create table public.inventory_stock(branch_id uuid,barcode text,snapshot_id uuid,quantity int,serialized boolean,primary key(branch_id,barcode));
create table public.inventory_serials(branch_id uuid,barcode text,serial text,received_on date,status text,primary key(branch_id,barcode,serial));
create table public.inventory_sale_allocations(sale_id uuid,branch_id uuid,barcode text,snapshot_id uuid,quantity int,base_quantity int,serials jsonb,base_serials jsonb,primary key(sale_id,barcode));
create table public.manual_sale_serial_entries(id uuid primary key default gen_random_uuid(),branch_id uuid,barcode text,serial text,entered_by uuid,sale_id uuid);
create table public.inventory_transfers(from_branch uuid,to_branch uuid,barcode text,status text,serials jsonb,dispatched_at timestamptz,resolved_at timestamptz);
-- Exact deployed function definitions, no live customer or inventory data.
CREATE OR REPLACE FUNCTION public.is_test_profile(p_name text, p_login text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select coalesce(p_name, '') ~* '^\s*test([^a-z]|$)' or coalesce(p_login, '') ~* '^\s*test([^a-z]|$)';
$function$;

CREATE OR REPLACE FUNCTION public.is_test_sale(p_customer text, p_invoice text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  select coalesce(p_customer, '') ~* '^\s*test([^a-z]|$)' or coalesce(p_invoice, '') ~* '^\s*test([^a-z]|$)';
$function$;

CREATE OR REPLACE FUNCTION public.inventory_sales_only_count(p_units jsonb)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select count(*)::integer from jsonb_array_elements(coalesce(p_units,'[]')) x
    where coalesce((x->>'sales_only')::boolean,false);
$function$;

CREATE OR REPLACE FUNCTION public.inventory_serial_reserved(p_branch uuid, p_barcode text, p_serial text, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select exists(
    select 1 from public.inventory_sale_allocations a
    join public.inventory_stock s on s.branch_id=a.branch_id and s.barcode=a.barcode and s.snapshot_id=a.snapshot_id
    where a.branch_id=p_branch and a.barcode=p_barcode and (p_exclude is null or a.sale_id<>p_exclude)
      and exists(select 1 from jsonb_array_elements(a.serials) x where lower(trim(x->>'serial'))=lower(trim(p_serial)))
      and not exists(select 1 from jsonb_array_elements(a.base_serials) x where lower(trim(x->>'serial'))=lower(trim(p_serial)))
  );
$function$;

CREATE OR REPLACE FUNCTION public.inventory_sale_serial_eligible(p_branch uuid, p_barcode text, p_serial text, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select exists(
    select 1 from public.inventory_serials u join public.branches b on b.id=u.branch_id
    where u.branch_id=p_branch and u.barcode=p_barcode and lower(trim(u.serial))=lower(trim(p_serial))
      and u.status in ('available','absent')
      and not exists(select 1 from public.sale_serials ss
        where ss.dealer_id=b.dealer_id and lower(ss.barcode)=lower(p_barcode)
          and lower(trim(ss.serial))=lower(trim(p_serial)) and (p_exclude is null or ss.sale_id<>p_exclude)
    and not exists(select 1 from public.sales_returns r where r.return_sale_id=ss.sale_id)
    and not exists(select 1 from public.sales_returns r join public.sales_return_lines rl on rl.return_id=r.id
      join public.sale_lines ol on ol.id=rl.source_line_id
      where r.source_sale_id=ss.sale_id and ol.barcode=ss.barcode and rl.serials @> jsonb_build_array(ss.serial)))
      and not exists(select 1 from public.inventory_serials other join public.branches ob on ob.id=other.branch_id
        where ob.dealer_id=b.dealer_id and other.branch_id<>p_branch and lower(other.barcode)=lower(p_barcode)
          and lower(trim(other.serial))=lower(trim(p_serial)) and other.status in ('available','transit'))
      and not exists(select 1 from public.inventory_transfers t
        where t.from_branch=p_branch and t.barcode=p_barcode and t.status in ('transit','received')
          and exists(select 1 from jsonb_array_elements(t.serials) x where lower(trim(x->>'serial'))=lower(trim(p_serial)))
          and (t.status='transit' or (u.status='absent' and not exists(
            select 1 from public.inventory_transfers back where back.to_branch=p_branch and back.barcode=p_barcode and back.status='received'
              and back.resolved_at>t.dispatched_at
              and exists(select 1 from jsonb_array_elements(back.serials) x where lower(trim(x->>'serial'))=lower(trim(p_serial)))))))
  );
$function$;

CREATE OR REPLACE FUNCTION public.inventory_lock(p_branch uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_dealer uuid;
begin
  select dealer_id into v_dealer from public.branches where id=p_branch;
  if v_dealer is not null then perform pg_advisory_xact_lock(hashtextextended(v_dealer::text,9185)); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_branch::text,9184));
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_ps_sale(p_customer_name text, p_invoice_number text, p_sold_on date, p_lines jsonb, p_sale_id uuid DEFAULT NULL::uuid, p_payment_mode text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_dealer_id uuid;
  v_branch_id uuid;
  v_role text;
  v_sale_id uuid;
  v_sale_created_at timestamptz;
  v_line jsonb;
  v_barcode text;
  v_price numeric(12, 2);
  v_srp numeric(12, 2);
  v_quantity integer;
  v_product public.products%rowtype;
  v_before jsonb;
  v_invoice text := trim(coalesce(p_invoice_number, ''));
  v_customer text := trim(coalesce(p_customer_name, ''));
  v_mode text := trim(coalesce(p_payment_mode, ''));
  v_old_mode text;
begin
  if v_actor is null then
    raise exception 'Authentication is required to record a sale.';
  end if;

  select p.dealer_id, p.branch_id, p.role
    into v_dealer_id, v_branch_id, v_role
  from public.profiles p
  where p.id = v_actor
    and p.active;

  if not found or v_role not in ('ps', 'manager', 'district_manager', 'admin') or not public.is_dealer_member(v_dealer_id) then
    raise exception 'An active Product Specialist, Branch Manager or Administrator account is required.';
  end if;

  if v_customer = '' or v_invoice = '' or p_sold_on is null then
    raise exception 'Customer, invoice number, and sale date are required.';
  end if;

  if v_mode = '' then
    raise exception 'Choose a mode of payment.';
  end if;

  if p_lines is null
    or jsonb_typeof(p_lines) is distinct from 'array'
    or jsonb_array_length(p_lines) = 0 then
    raise exception 'At least one product line is required.';
  end if;

  if p_sale_id is not null then
    select s.payment_mode into v_old_mode from public.sales s where s.id = p_sale_id and s.dealer_id = v_dealer_id;
  end if;
  if not exists (select 1 from public.payment_modes m where m.dealer_id = v_dealer_id and lower(m.name) = lower(v_mode))
     and lower(coalesce(v_old_mode, '')) <> lower(v_mode) then
    raise exception 'Choose a mode of payment from the list.';
  end if;

  if p_sale_id is null then
    if v_role <> 'ps' then
      raise exception 'Only a Product Specialist can record a new sale.';
    end if;
    insert into public.sales (dealer_id, branch_id, ps_id, customer_name, invoice_number, sold_on, payment_mode)
    values (v_dealer_id, v_branch_id, v_actor, v_customer, v_invoice, p_sold_on, v_mode)
    returning id into v_sale_id;
  else
    select s.branch_id, s.created_at
      into v_branch_id, v_sale_created_at
    from public.sales s
    where s.id = p_sale_id
      and s.dealer_id = v_dealer_id;

    if not found
      or (v_role = 'ps' and not exists (
        select 1 from public.sales s
        where s.id = p_sale_id
          and s.dealer_id = v_dealer_id
          and s.branch_id = v_branch_id
          and s.ps_id = v_actor
      ))
      or (v_role in ('manager', 'district_manager') and not public.can_edit_branch_sale(v_branch_id, v_sale_created_at)) then
      raise exception 'The sale is not editable by this account or assignment.';
    end if;

    select jsonb_build_object(
      'sale', jsonb_build_object(
        'customer_name', s.customer_name,
        'invoice_number', s.invoice_number,
        'sold_on', s.sold_on,
        'payment_mode', s.payment_mode
      ),
      'lines', coalesce(
        jsonb_agg(jsonb_build_object(
          'barcode', sl.barcode,
          'model_description', sl.model_description,
          'brand', sl.brand,
          'category', sl.category,
          'sub_category', sl.sub_category,
          'srp', sl.srp,
          'selling_price', sl.selling_price,
          'quantity', sl.quantity
        )) filter (where sl.id is not null),
        '[]'::jsonb
      )
    )
    into v_before
    from public.sales s
    left join public.sale_lines sl on sl.sale_id = s.id
    where s.id = p_sale_id
      and s.dealer_id = v_dealer_id
      and s.branch_id = v_branch_id
      and (
        (v_role = 'ps' and s.ps_id = v_actor)
        or (v_role in ('manager', 'district_manager') and public.can_edit_branch_sale(s.branch_id, s.created_at))
        or v_role = 'admin'
      )
    group by s.id;

    if v_before is null then
      raise exception 'The sale was not found or does not belong to this Product Specialist.';
    end if;

    insert into public.sale_edit_history (dealer_id, branch_id, sale_id, edited_by, previous_values)
    values (v_dealer_id, v_branch_id, p_sale_id, v_actor, v_before);

    update public.sales
    set customer_name = v_customer,
        invoice_number = v_invoice,
        sold_on = p_sold_on,
        payment_mode = v_mode,
        updated_at = now()
    where id = p_sale_id;

    delete from public.sale_lines where sale_id = p_sale_id;
    v_sale_id := p_sale_id;
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_barcode := public.normalize_barcode(v_line ->> 'barcode');

    begin
      v_price := (v_line ->> 'selling_price')::numeric;
      v_quantity := (v_line ->> 'quantity')::integer;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Each product line needs a valid selling price and whole-number quantity.';
    end;

    if v_barcode = '' or v_price is null or v_price < 0 or v_quantity is null or v_quantity < 1 then
      raise exception 'Each product line needs a catalog barcode, non-negative price, and positive quantity.';
    end if;

    select p.*
      into v_product
    from public.products p
    where p.dealer_id = v_dealer_id
      and p.branch_id = v_branch_id
      and p.barcode = v_barcode
      and p.active;

    if not found then
      raise exception 'Barcode % is not active in this branch product catalog.', v_barcode;
    end if;

    begin
      v_srp := nullif(trim(coalesce(v_line ->> 'srp', '')), '')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'SRP must be a valid number.';
    end;
    if v_srp is null then
      v_srp := v_product.srp;
    end if;
    if v_srp is not null and v_srp < 0 then
      raise exception 'SRP cannot be negative.';
    end if;

    insert into public.sale_lines (
      dealer_id, branch_id, sale_id, barcode, model_description, brand, category, sub_category, srp, selling_price, quantity
    )
    values (
      v_dealer_id, v_branch_id, v_sale_id, v_product.barcode,
      v_product.model_description, v_product.brand, v_product.category, v_product.sub_category, v_srp, v_price, v_quantity
    );
  end loop;

  if p_sale_id is null then
    insert into public.notifications (dealer_id, branch_id, recipient_id, sale_id, message)
    values (
      v_dealer_id, v_branch_id, v_actor, v_sale_id,
      format('New sale recorded · %s', v_invoice)
    );

    insert into public.notifications (dealer_id, branch_id, recipient_id, sale_id, message)
    select v_dealer_id, v_branch_id, mb.manager_id, v_sale_id,
      format('New sale recorded · %s', v_invoice)
    from public.manager_branches mb
    join public.profiles manager on manager.id = mb.manager_id
    where mb.dealer_id = v_dealer_id
      and mb.branch_id = v_branch_id
      and manager.active
      and manager.role = 'manager';
  end if;

  return v_sale_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_sale_extras(p_sale_id uuid, p_city text, p_barangay text, p_serials jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_actor uuid := (select auth.uid());
  v_dealer uuid;
  v_role text;
  v_branch uuid;
  v_sale public.sales%rowtype;
begin
  if v_actor is null then
    raise exception 'Authentication is required.';
  end if;

  select p.dealer_id, p.role, p.branch_id into v_dealer, v_role, v_branch
  from public.profiles p where p.id = v_actor and p.active;
  if not found or v_role not in ('ps', 'manager', 'district_manager', 'admin') then
    raise exception 'An active Product Specialist, Branch Manager or Administrator account is required.';
  end if;

  select * into v_sale from public.sales s where s.id = p_sale_id and s.dealer_id = v_dealer;
  if not found
    or (v_role = 'ps' and (v_sale.ps_id <> v_actor or v_sale.branch_id is distinct from v_branch))
    or (v_role in ('manager', 'district_manager') and not public.can_edit_branch_sale(v_sale.branch_id, v_sale.created_at)) then
    raise exception 'The sale is not editable by this account.';
  end if;

  update public.sales
  set city = nullif(trim(coalesce(p_city, '')), ''),
      barangay = nullif(trim(coalesce(p_barangay, '')), '')
  where id = p_sale_id;

  delete from public.sale_serials where sale_id = p_sale_id;

  if p_serials is not null and jsonb_typeof(p_serials) = 'array' then
    insert into public.sale_serials (dealer_id, branch_id, sale_id, barcode, position, serial)
    select v_dealer, v_sale.branch_id, p_sale_id, trim(item.value ->> 'barcode'), item.ord::integer,
           trim(item.value ->> 'serial')
    from jsonb_array_elements(p_serials) with ordinality as item(value, ord)
    where length(trim(coalesce(item.value ->> 'serial', ''))) > 0
      and exists (select 1 from public.sale_lines sl
                  where sl.sale_id = p_sale_id and sl.barcode = trim(item.value ->> 'barcode'));
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.inventory_apply_sale(p_sale uuid, p_before jsonb, p_reconcile boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  s public.sales; stock public.inventory_stock; a public.inventory_sale_allocations;
  code text; desired integer; chosen jsonb; base_qty integer; base_units jsonb; unit jsonb; other jsonb;
  v_current integer; v_delta integer; v_status text; v_date date; v_test boolean;
begin
  select * into s from public.sales where id=p_sale;
  perform public.inventory_lock(s.branch_id);
  if not exists(select 1 from public.inventory_stock where branch_id=s.branch_id) then return; end if;
  select public.is_test_sale(s.customer_name,s.invoice_number) or public.is_test_profile(p.full_name,p.login_id)
    into v_test from public.profiles p where p.id=s.ps_id;
  for code in
    select distinct barcode from (
      select barcode from public.sale_lines where sale_id=p_sale
      union select barcode from public.inventory_sale_allocations where sale_id=p_sale
      union select x->>'barcode' from jsonb_array_elements(coalesce(p_before,'[]')) x
    ) codes
  loop
    select * into stock from public.inventory_stock where branch_id=s.branch_id and barcode=code for update;
    desired:=case when coalesce(v_test,false) then 0 else coalesce((select sum(quantity) from public.sale_lines where sale_id=p_sale and barcode=code),0) end;
    if stock.barcode is null then
      if desired<>0 and not (
   (select count(*) from public.sale_serials ss where ss.sale_id=p_sale and ss.barcode=code)=desired
   and not exists(select 1 from public.sale_serials ss where ss.sale_id=p_sale and ss.barcode=code and not exists(
     select 1 from public.manual_sale_serial_entries m where m.branch_id=s.branch_id and m.barcode=code and lower(btrim(m.serial))=lower(btrim(ss.serial))))
 ) then raise exception 'Barcode % has no inventory. Ask a manager to import stock.',code; end if;
      continue;
    end if;
    select * into a from public.inventory_sale_allocations where sale_id=p_sale and barcode=code;
    base_qty:=coalesce(a.base_quantity,(select (x->>'quantity')::integer from jsonb_array_elements(coalesce(p_before,'[]')) x where x->>'barcode'=code),0);
    base_units:=coalesce(a.base_serials,(select x->'serials' from jsonb_array_elements(coalesce(p_before,'[]')) x where x->>'barcode'=code),'[]');
    chosen:='[]';
    if desired>0 and (stock.serialized or exists(select 1 from public.sale_serials where sale_id=p_sale and barcode=code)) then
      if (select count(*) from public.sale_serials where sale_id=p_sale and barcode=code)<>desired then raise exception 'Choose one available serial per unit of %.',code; end if;
      if exists(select 1 from public.sale_serials where sale_id=p_sale and barcode=code group by lower(trim(serial)) having count(*)>1) then raise exception 'A serial cannot be selected twice for the same product.'; end if;
      for unit in select jsonb_build_object('serial',trim(serial)) from public.sale_serials where sale_id=p_sale and barcode=code loop
        select received_on into v_date from public.inventory_serials where branch_id=s.branch_id and barcode=code and serial=unit->>'serial';
        chosen:=chosen||jsonb_build_array(unit||jsonb_build_object('received_on',v_date,'sales_only',
        coalesce((select coalesce((x->>'sales_only')::boolean,false) from jsonb_array_elements(coalesce(a.serials,base_units)) x where x->>'serial'=unit->>'serial' limit 1),
          exists(select 1 from public.inventory_serials u where u.branch_id=s.branch_id and u.barcode=code and u.serial=unit->>'serial' and u.status='absent'))));
      end loop;
    elsif desired>0 and exists(select 1 from public.sale_serials where sale_id=p_sale and barcode=code) then
      raise exception 'This product is not serialized; remove its serial selection.';
    end if;
    if base_qty<>0 and not p_reconcile and (desired<>coalesce(a.quantity,base_qty)
      or (select array_agg(x->>'serial' order by x->>'serial') from jsonb_array_elements(chosen) x)
        is distinct from (select array_agg(x->>'serial' order by x->>'serial') from jsonb_array_elements(coalesce(a.serials,base_units)) x)) then
      raise exception 'This sale is included in a stock baseline. Confirm applying this correction to current inventory.';
    end if;
    v_current:=stock.quantity+coalesce(a.quantity-public.inventory_sales_only_count(a.serials)-a.base_quantity+public.inventory_sales_only_count(a.base_serials),0);
    -- Undo only this sale's current-baseline serial effects before applying its revised delta.
    for unit in select value from jsonb_array_elements(coalesce(a.serials,'[]')) loop
      if not exists(select 1 from jsonb_array_elements(base_units) x where x->>'serial'=unit->>'serial') then
        update public.inventory_serials set status=case when coalesce((unit->>'sales_only')::boolean,false) then 'absent' else 'available' end where branch_id=s.branch_id and barcode=code and serial=unit->>'serial' and status='sold';
      end if;
    end loop;
    for unit in select value from jsonb_array_elements(base_units) loop
      if a.sale_id is not null and not exists(select 1 from jsonb_array_elements(a.serials) x where x->>'serial'=unit->>'serial') then
        select status into v_status from public.inventory_serials where branch_id=s.branch_id and barcode=code and serial=unit->>'serial';
        if v_status is distinct from (case when coalesce((unit->>'sales_only')::boolean,false) then 'absent' else 'available' end) then raise exception 'A previously restored serial is no longer available. Resolve its inventory movement first.'; end if;
        update public.inventory_serials set status='sold' where branch_id=s.branch_id and barcode=code and serial=unit->>'serial';
      end if;
    end loop;
    v_delta:=desired-public.inventory_sales_only_count(chosen)-base_qty+public.inventory_sales_only_count(base_units);
    if v_current-v_delta<0 then raise exception 'Insufficient available quantity for barcode %.',code; end if;
    for unit in select value from jsonb_array_elements(chosen) loop
      if not exists(select 1 from jsonb_array_elements(base_units) x where x->>'serial'=unit->>'serial') then
        select status into v_status from public.inventory_serials where branch_id=s.branch_id and barcode=code and serial=unit->>'serial';
        if not public.inventory_sale_serial_eligible(s.branch_id,code,unit->>'serial',p_sale)
          or v_status is distinct from (case when coalesce((unit->>'sales_only')::boolean,false) then 'absent' else 'available' end)
        then raise exception 'Serial % for barcode % is not available for sales entry.',unit->>'serial',code; end if;
        update public.inventory_serials set status='sold' where branch_id=s.branch_id and barcode=code and serial=unit->>'serial';
      end if;
    end loop;
    for unit in select value from jsonb_array_elements(base_units) loop
      if not exists(select 1 from jsonb_array_elements(chosen) x where x->>'serial'=unit->>'serial') then
        if coalesce((unit->>'sales_only')::boolean,false) then
          update public.inventory_serials set status='absent' where branch_id=s.branch_id and barcode=code and serial=unit->>'serial' and status='sold';
          continue;
        end if;
        if public.inventory_serial_reserved(s.branch_id,code,unit->>'serial',p_sale) or exists(
          select 1 from public.inventory_transfers t join public.inventory_snapshots snap on snap.id=stock.snapshot_id
          where t.from_branch=s.branch_id and t.barcode=code and t.status in ('transit','received')
            and t.dispatched_at>=snap.imported_at
            and exists(select 1 from jsonb_array_elements(t.serials) x where x->>'serial'=unit->>'serial')
        ) then raise exception 'Cannot restore serial %: it belongs to a later sale or transfer. Reconcile inventory first.',unit->>'serial'; end if;
        if exists(select 1 from public.inventory_serials where branch_id=s.branch_id and barcode=code and serial=unit->>'serial' and status in ('available','transit')) then
          raise exception 'Cannot restore serial %: it is already available or in transit.',unit->>'serial';
        end if;
        insert into public.inventory_serials values(s.branch_id,code,unit->>'serial',nullif(unit->>'received_on','')::date,'available')
          on conflict(branch_id,barcode,serial) do update set status='available',received_on=coalesce(excluded.received_on,inventory_serials.received_on);
      end if;
    end loop;
    update public.inventory_stock set quantity=v_current-v_delta where branch_id=s.branch_id and barcode=code;
    insert into public.inventory_sale_allocations values(p_sale,s.branch_id,code,stock.snapshot_id,desired,base_qty,chosen,base_units)
      on conflict(sale_id,barcode) do update set quantity=desired,serials=chosen,base_quantity=base_qty,base_serials=base_units,snapshot_id=stock.snapshot_id;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_inventory_sale(p_customer_name text, p_invoice_number text, p_sold_on date, p_lines jsonb, p_sale_id uuid DEFAULT NULL::uuid, p_payment_mode text DEFAULT NULL::text, p_city text DEFAULT NULL::text, p_barangay text DEFAULT NULL::text, p_serials jsonb DEFAULT '[]'::jsonb, p_reconcile boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_id uuid; v_branch uuid; v_before jsonb;
begin
  if nullif(btrim(p_city),'') is null or nullif(btrim(p_barangay),'') is null then
    raise exception 'City / municipality and barangay are required.';
  end if;
  if p_sale_id is not null then
    select branch_id into v_branch from public.sales where id=p_sale_id;
  else select branch_id into v_branch from public.profiles where id=auth.uid(); end if;
  perform public.inventory_lock(v_branch);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 then raise exception 'At least one sale item is required.'; end if;
  if p_serials is null or jsonb_typeof(p_serials)<>'array' then raise exception 'Serials must be an array.'; end if;
  if exists(select 1 from jsonb_array_elements(p_serials) x where jsonb_typeof(x)<>'object'
    or nullif(trim(x->>'serial'),'') is null or not exists(
      select 1 from jsonb_array_elements(p_lines) l where public.normalize_barcode(l->>'barcode')=public.normalize_barcode(x->>'barcode')
    )) then raise exception 'Each serial choice must name a sale product and a nonblank available serial.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('barcode',public.normalize_barcode(x->>'barcode'),'serial',trim(x->>'serial')) order by ord),'[]')
    into p_serials from jsonb_array_elements(p_serials) with ordinality u(x,ord);
  if not exists(select 1 from public.inventory_stock where branch_id=v_branch) and jsonb_array_length(p_serials)>0
   and exists(select 1 from jsonb_array_elements(p_serials) x where not exists(
     select 1 from public.manual_sale_serial_entries m where m.branch_id=v_branch and m.barcode=x->>'barcode' and lower(btrim(m.serial))=lower(btrim(x->>'serial')))) then
    raise exception 'Import branch inventory before selecting sale serials.';
  end if;
  if p_sale_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('barcode',l.barcode,'quantity',l.qty,'serials',
      coalesce((select jsonb_agg(jsonb_build_object('serial',ss.serial,'received_on',u.received_on)) from public.sale_serials ss
        left join public.inventory_serials u on u.branch_id=v_branch and u.barcode=ss.barcode and u.serial=ss.serial
        where ss.sale_id=p_sale_id and ss.barcode=l.barcode),'[]'))),'[]')
      into v_before from (select barcode,sum(quantity) qty from public.sale_lines where sale_id=p_sale_id group by barcode) l;
  end if;
  v_id:=public.save_ps_sale(p_customer_name,p_invoice_number,p_sold_on,p_lines,p_sale_id,p_payment_mode);
  perform public.save_sale_extras(v_id,p_city,p_barangay,p_serials);
  perform public.inventory_apply_sale(v_id,v_before,coalesce(p_reconcile,false));
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_sale_with_delivery_internal(p_customer_name text, p_invoice_number text, p_sold_on date, p_lines jsonb, p_sale_id uuid DEFAULT NULL::uuid, p_payment_mode text DEFAULT NULL::text, p_city text DEFAULT NULL::text, p_barangay text DEFAULT NULL::text, p_serials jsonb DEFAULT '[]'::jsonb, p_reconcile boolean DEFAULT false, p_fulfillment_method text DEFAULT NULL::text, p_dg_amount numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_id uuid; v_previous jsonb; v_history uuid[]; v_method text; v_branch uuid;
begin
  v_method:=nullif(btrim(p_fulfillment_method),'');
  if v_method is null and p_sale_id is null
    or v_method is not null and v_method not in ('delivery','pickup') then
    raise exception 'Choose Delivery or Pick up.';
  end if;
  
  if v_method = 'delivery' and p_dg_amount is null then
    raise exception 'Enter a Delivery Guarranty amount. Use 0.00 for free delivery.';
  end if;
  if p_dg_amount is not null and (p_dg_amount<0 or p_dg_amount>9999999999.99
    or p_dg_amount::text in ('NaN','Infinity','-Infinity') or round(p_dg_amount,2)<>p_dg_amount) then
    raise exception 'Delivery Guarranty must be zero or a positive amount with at most two decimal places.';
  end if;
  if p_dg_amount is not null and v_method is distinct from 'delivery' then
    raise exception 'Delivery Guarranty is available for Delivery sales only.';
  end if;
  if p_sale_id is not null then
    select branch_id into v_branch from public.sales where id=p_sale_id;
    perform public.inventory_lock(v_branch);
    -- Serialize concurrent edits before capturing the prior delivery fee.
    perform 1 from public.sales where id=p_sale_id for update;
    select jsonb_build_object('fulfillment_method',s.fulfillment_method,'delivery_guarranty_amount',g.amount)
      into v_previous from public.sales s left join public.sale_delivery_guaranties g on g.sale_id=s.id where s.id=p_sale_id;
    if v_method is null and v_previous->>'fulfillment_method' is not null then
      raise exception 'Choose Delivery or Pick up.';
    end if;
    select coalesce(array_agg(id),'{}') into v_history from public.sale_edit_history where sale_id=p_sale_id;
  end if;
  v_id:=public.save_inventory_sale(p_customer_name,p_invoice_number,p_sold_on,p_lines,p_sale_id,
    p_payment_mode,p_city,p_barangay,p_serials,p_reconcile);
  update public.sales set fulfillment_method=v_method where id=v_id;
  if p_dg_amount is null then
    delete from public.sale_delivery_guaranties where sale_id=v_id;
  else
    insert into public.sale_delivery_guaranties values(v_id,p_dg_amount)
      on conflict(sale_id) do update set amount=excluded.amount;
  end if;
  if p_sale_id is not null then
    update public.sale_edit_history set previous_values=previous_values||v_previous
      where sale_id=v_id and not (id=any(v_history));
  end if;
  return v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.save_sale_with_delivery(p_customer_name text, p_invoice_number text, p_sold_on date, p_lines jsonb, p_sale_id uuid DEFAULT NULL::uuid, p_payment_mode text DEFAULT NULL::text, p_city text DEFAULT NULL::text, p_barangay text DEFAULT NULL::text, p_serials jsonb DEFAULT '[]'::jsonb, p_reconcile boolean DEFAULT false, p_fulfillment_method text DEFAULT NULL::text, p_dg_amount numeric DEFAULT NULL::numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_branch uuid;v_dealer uuid;v_id uuid;v_code text;v_serial text;v_known public.inventory_serials;v_row jsonb;v_new uuid[]:='{}';v_entry uuid;
begin
 if p_sale_id is null then
  select branch_id into v_branch from public.profiles where id=auth.uid() and role='ps' and active;
 else
  select s.branch_id into v_branch from public.sales s join public.profiles p on p.id=auth.uid()
    where s.id=p_sale_id and p.active and p.dealer_id=s.dealer_id
      and ((p.role='ps' and s.ps_id=p.id and p.branch_id=s.branch_id)
        or (p.role in ('manager', 'district_manager') and public.can_edit_branch_sale(s.branch_id,s.created_at)) or p.role='admin');
 end if;
 if v_branch is null then raise exception 'The sale is not editable by this account or assignment.'; end if;
 select dealer_id into v_dealer from public.branches where id=v_branch;
 
 if jsonb_typeof(p_lines) is distinct from 'array' then
  raise exception 'Sale products must be an array.';
 end if;
 if exists(select 1 from jsonb_array_elements(p_lines) x
   where jsonb_typeof(x->'srp') is distinct from 'number') then
  raise exception 'Enter an SRP for every product. Use a valid non-negative amount.';
 end if;
 if exists(select 1 from jsonb_array_elements(p_lines) x where (x->>'srp')::numeric<0) then
  raise exception 'Enter an SRP for every product. Use a valid non-negative amount.';
 end if;
 perform public.inventory_lock(v_branch);
 if p_sale_id is not null then perform 1 from public.sales where id=p_sale_id for update; end if;
 if jsonb_typeof(p_serials) is distinct from 'array' then raise exception 'Serials must be an array.'; end if;
 if exists(select 1 from jsonb_array_elements(p_serials) x group by public.normalize_barcode(x->>'barcode'),lower(btrim(x->>'serial')) having count(*)>1)
   then raise exception 'A serial cannot be selected twice for the same product.'; end if;
 for v_row in select value from jsonb_array_elements(p_serials) loop
  v_code:=public.normalize_barcode(v_row->>'barcode');v_serial:=btrim(v_row->>'serial');
  if nullif(v_serial,'') is null or not exists(select 1 from jsonb_array_elements(p_lines) l where public.normalize_barcode(l->>'barcode')=v_code)
    then raise exception 'Each serial must name a sale product and a nonblank serial.'; end if;
  select * into v_known from public.inventory_serials where branch_id=v_branch and barcode=v_code and lower(btrim(serial))=lower(v_serial);
  if v_known.serial is null then
   if coalesce(v_row->>'manual','false')<>'true' then raise exception 'Confirm adding missing serial %.',v_serial; end if;
   if exists(select 1 from public.sale_serials ss where ss.dealer_id=v_dealer and lower(ss.barcode)=lower(v_code) and lower(btrim(ss.serial))=lower(v_serial) and ss.sale_id is distinct from p_sale_id)
     or exists(select 1 from public.inventory_serials u join public.branches b on b.id=u.branch_id where b.dealer_id=v_dealer and u.barcode=v_code and lower(btrim(u.serial))=lower(v_serial) and u.status in ('sold','transit','available'))
     or exists(select 1 from public.inventory_transfers t join public.branches b on b.id=t.from_branch where b.dealer_id=v_dealer and t.barcode=v_code and t.status in ('transit','received') and exists(select 1 from jsonb_array_elements(t.serials) x where lower(btrim(x->>'serial'))=lower(v_serial)))
     then raise exception 'Serial % is already sold, in transit, or recorded at another branch.',v_serial; end if;
   insert into public.inventory_serials(branch_id,barcode,serial,status) values(v_branch,v_code,v_serial,'absent');
   insert into public.manual_sale_serial_entries(branch_id,barcode,serial,entered_by) values(v_branch,v_code,v_serial,auth.uid()) returning id into v_entry;
   v_new:=array_append(v_new,v_entry);
  else
   if v_known.serial<>v_serial then raise exception 'Use the exact recorded serial %.',v_known.serial; end if;
   if not exists(select 1 from public.sale_serials where sale_id=p_sale_id and barcode=v_code and serial=v_serial)
     and not public.inventory_sale_serial_eligible(v_branch,v_code,v_serial,p_sale_id)
     then raise exception 'Serial % is not available for sales entry.',v_serial; end if;
  end if;
 end loop;
 -- Uninitialized products have no allocator row; restore only their prior manual units before an edit.
 update public.inventory_serials u set status='absent' where u.branch_id=v_branch and u.status='sold'
   and exists(select 1 from public.sale_serials ss where ss.sale_id=p_sale_id and ss.barcode=u.barcode and ss.serial=u.serial)
   and exists(select 1 from public.manual_sale_serial_entries m where m.branch_id=u.branch_id and m.barcode=u.barcode and m.serial=u.serial)
   and not exists(select 1 from public.inventory_sale_allocations a where a.sale_id=p_sale_id and a.barcode=u.barcode);
 v_id:=public.save_sale_with_delivery_internal(p_customer_name,p_invoice_number,p_sold_on,p_lines,p_sale_id,p_payment_mode,p_city,p_barangay,p_serials,p_reconcile,p_fulfillment_method,p_dg_amount);
 update public.manual_sale_serial_entries set sale_id=v_id where id=any(v_new);
 if exists(select 1 from public.sale_serials ss where ss.sale_id=v_id and not exists(select 1 from public.inventory_stock st where st.branch_id=v_branch and st.barcode=ss.barcode)
   group by ss.barcode having count(*)<>(select sum(quantity) from public.sale_lines where sale_id=v_id and barcode=ss.barcode))
   then raise exception 'Choose one serial per unit.'; end if;
 update public.inventory_serials u set status='sold' where u.branch_id=v_branch
   and exists(select 1 from public.sale_serials ss where ss.sale_id=v_id and ss.barcode=u.barcode and ss.serial=u.serial)
   and exists(select 1 from public.manual_sale_serial_entries m where m.branch_id=u.branch_id and m.barcode=u.barcode and m.serial=u.serial)
   and not exists(select 1 from public.inventory_sale_allocations a where a.sale_id=v_id and a.barcode=u.barcode);
 return v_id;
end$function$;
-- Read-only extracted function definition from current production; no records.
CREATE OR REPLACE FUNCTION branchline_private.save_promotion_sales(p_bundles jsonb, p_customer_name text, p_invoice_number text, p_sold_on date, p_regular_lines jsonb, p_payment_mode text, p_city text, p_barangay text, p_serials jsonb, p_fulfillment_method text, p_dg_amount numeric, p_sale_id uuid, p_reconcile boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_bundle jsonb;
  v_groups jsonb := '[]'::jsonb;
  v_all_lines jsonb := '[]'::jsonb;
  p_promotion uuid;
  p_bundle_total numeric;
  p_acknowledge_warnings boolean;
  v_promo public.reviewed_promotions%rowtype;
  v_actor public.profiles%rowtype;
  v_branch uuid;
  v_saved_group public.sale_promotion_groups%rowtype;
  v_saved_group_id uuid;
  v_seen_groups uuid[] := '{}';
  v_previous_groups jsonb := '[]';
  v_previous_history uuid[];
  v_previous_serials jsonb;
  v_previous_address jsonb;
  v_component jsonb;
  v_product public.products%rowtype;
  v_weight numeric:=0;
  v_cents numeric;
  v_rows jsonb:='[]'::jsonb;
  v_line jsonb;
  v_lines jsonb;
  v_sale uuid;
  v_group uuid;
  v_line_id uuid;
  v_total numeric;
  v_order integer:=0;
begin
  select * into v_actor from public.profiles where id=auth.uid() and active;
  if not found then
    raise exception 'An active account is required.';
  end if;
  if p_sale_id is null then
    if v_actor.role <> 'ps' then
      raise exception 'An active product specialist must record the sale.';
    end if;
    v_branch := v_actor.branch_id;
  else
    select s.branch_id into v_branch
    from public.sales s
    where s.id = p_sale_id and s.dealer_id = v_actor.dealer_id
      and (
        (v_actor.role = 'ps' and s.ps_id = v_actor.id and s.branch_id = v_actor.branch_id)
        or (v_actor.role in ('manager', 'district_manager') and public.can_edit_branch_sale(s.branch_id, s.created_at))
        or v_actor.role = 'admin'
      );
    if v_branch is null then
      raise exception 'The sale is not editable by this account or assignment.';
    end if;
  end if;
  if jsonb_typeof(p_bundles) is distinct from 'array' then
    raise exception 'Provide the bundles for this invoice.';
  end if;
  if (p_sale_id is null and jsonb_array_length(p_bundles)=0) or jsonb_array_length(p_bundles)>50 then
    raise exception 'Provide between 1 and 50 bundles per invoice.';
  end if;
  if p_regular_lines is null or jsonb_typeof(p_regular_lines) is distinct from 'array' then
    raise exception 'Other sale lines must be an array.'; end if;
  if jsonb_array_length(p_regular_lines)>500 then raise exception 'Too many regular sale lines.'; end if;
  perform public.inventory_lock(v_branch);
  if p_sale_id is not null then
    perform 1 from public.sales where id = p_sale_id for update;
    if not found then raise exception 'The sale is no longer available. Refresh the sales view.'; end if;
    select coalesce(jsonb_agg(to_jsonb(g) || jsonb_build_object('lines', (
      select jsonb_agg(to_jsonb(l) || jsonb_build_object('component_id', pl.component_id, 'free', pl.free) order by l.id)
      from public.sale_promotion_lines pl join public.sale_lines l on l.id=pl.line_id
      where pl.group_id=g.id and pl.sale_id=g.sale_id
    )) order by g.id),'[]') into v_previous_groups
    from public.sale_promotion_groups g where g.sale_id=p_sale_id;
    if jsonb_array_length(v_previous_groups)>0 then
      if v_actor.role='ps' then raise exception 'Ask your manager to correct this bundle sale.'; end if;
      if exists(select 1 from public.sales_returns r where r.source_sale_id=p_sale_id or r.return_sale_id=p_sale_id) then
        raise exception 'This invoice is linked to a posted return and cannot be edited.';
      end if;
      select coalesce(array_agg(id),'{}') into v_previous_history from public.sale_edit_history where sale_id=p_sale_id;
      select coalesce(jsonb_agg(to_jsonb(ss) order by ss.position),'[]') into v_previous_serials
        from public.sale_serials ss where ss.sale_id=p_sale_id;
      select jsonb_build_object('city',city,'barangay',barangay) into v_previous_address from public.sales where id=p_sale_id;
    end if;
  end if;
  for v_bundle in select value from jsonb_array_elements(p_bundles) loop
    if jsonb_typeof(v_bundle) is distinct from 'object'
      or jsonb_typeof(v_bundle->'promotion') is distinct from 'string'
      or jsonb_typeof(v_bundle->'bundle_total') is distinct from 'number'
      or jsonb_typeof(v_bundle->'acknowledge_warnings') is distinct from 'boolean' then
      raise exception 'Each bundle needs a promotion, selling price and confirmation status.';
    end if;
    p_promotion := (v_bundle->>'promotion')::uuid;
    p_bundle_total := (v_bundle->>'bundle_total')::numeric;
    p_acknowledge_warnings := (v_bundle->>'acknowledge_warnings')::boolean;
    v_saved_group_id := (v_bundle->>'group_id')::uuid;
    if v_saved_group_id is not null then
      if p_sale_id is null or v_saved_group_id=any(v_seen_groups) then
        raise exception 'Choose each saved bundle only once on its original invoice.';
      end if;
      select * into v_saved_group from public.sale_promotion_groups
        where id=v_saved_group_id and sale_id=p_sale_id and promotion_id=p_promotion;
      if not found then raise exception 'The saved bundle is no longer on this invoice. Reopen the sale.'; end if;
      v_seen_groups := array_append(v_seen_groups,v_saved_group_id);
      v_promo := jsonb_populate_record(null::public.reviewed_promotions,v_saved_group.source_snapshot);
    else
      select * into v_promo from public.reviewed_promotions where id=p_promotion for share;
      if not found or v_promo.revoked_at is not null then raise exception 'The promotion is unavailable in your branch.'; end if;
    end if;
    if v_promo.id is distinct from p_promotion or v_promo.dealer_id is distinct from v_actor.dealer_id
      or v_promo.branch_id is distinct from v_branch or not public.can_access_branch(v_branch) then
      raise exception 'The promotion is unavailable in your branch.';
    end if;
    if p_sold_on is null or not isfinite(p_sold_on)
      or (v_promo.valid_from is not null and p_sold_on<v_promo.valid_from)
      or (v_promo.valid_to is not null and p_sold_on>v_promo.valid_to) then
      raise exception 'The promotion is not active on the sale date.'; end if;
    if v_saved_group_id is null and (v_promo.valid_from is null or v_promo.valid_to is null or v_promo.price_conflict)
      and p_acknowledge_warnings is distinct from true then
      raise exception 'Confirm the incomplete promotion dates or conflicting source prices before recording this sale.'; end if;
    if p_bundle_total is null or p_bundle_total<0 or p_bundle_total>9999999999.99
      or p_bundle_total in ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)
      or p_bundle_total<>round(p_bundle_total,2) then
      raise exception 'Enter a valid non-negative bundle total with at most two decimals.'; end if;
    if v_saved_group_id is not null and p_bundle_total=v_saved_group.bundle_total then
      select jsonb_agg(jsonb_build_object('barcode',l.barcode,'quantity',l.quantity,'selling_price',l.selling_price,
        'srp',l.srp,'component_id',pl.component_id,'free',pl.free) order by l.id)
        into v_lines
        from public.sale_promotion_lines pl join public.sale_lines l on l.id=pl.line_id
        where pl.group_id=v_saved_group_id and pl.sale_id=p_sale_id;
      if v_lines is null then raise exception 'The saved bundle has no product lines.'; end if;
    else
      v_rows := '[]'::jsonb;
      v_weight := 0;
      v_order := 0;
      for v_component in select value from jsonb_array_elements(v_promo.components) loop
        select * into v_product from public.products where dealer_id=v_promo.dealer_id
          and branch_id=v_promo.branch_id and barcode=v_component->>'barcode' and active;
        if not found then raise exception 'Bundle product % is no longer active.',v_component->>'barcode'; end if;
        if v_saved_group_id is not null then
          select min(l.srp) into v_product.srp
          from public.sale_promotion_lines pl join public.sale_lines l on l.id=pl.line_id
          where pl.group_id=v_saved_group_id and pl.sale_id=p_sale_id and pl.component_id=v_component->>'id';
        end if;
        if v_product.srp is null or v_product.srp<0 then
          raise exception 'Bundle product % needs a standard SRP under the existing sale rules.',v_product.barcode; end if;
        if not (v_component->>'free')::boolean then
          v_weight:=v_weight+v_product.srp*(v_component->>'quantity')::integer;
        end if;
        v_order:=v_order+1;
        v_rows:=v_rows||jsonb_build_array(v_component||jsonb_build_object('srp',v_product.srp,'ordinal',v_order));
      end loop;
      if v_weight<=0 then raise exception 'Paid bundle products need a positive combined SRP.'; end if;
      v_cents:=p_bundle_total*100;
      with components as (
        select x, (x->>'quantity')::integer qty, (x->>'free')::boolean free,
          (x->>'ordinal')::integer ord,
          case when (x->>'free')::boolean then 0::numeric else (x->>'srp')::numeric end unit_weight
        from jsonb_array_elements(v_rows) x
      ), calculated as (
        select *,floor(v_cents*unit_weight/v_weight) base,
          mod(v_cents*unit_weight,v_weight) remainder from components
      ), ranked as (
        select *,coalesce(sum(qty) filter(where not free) over
          (order by remainder desc,x->>'id' rows between unbounded preceding and 1 preceding),0) previous_qty,
          v_cents-sum(base*qty) over () remaining from calculated
      ), split as (
        select *,case when free then 0 else greatest(0,least(qty,remaining-previous_qty))::integer end extra from ranked
      ), portions as (
        select x,ord,extra qty,(base+1)/100 price,0 part from split where extra>0
        union all
        select x,ord,qty-extra,base/100,1 from split where qty-extra>0
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'barcode',x->>'barcode','quantity',qty,'selling_price',price,'srp',x->'srp',
        'component_id',x->>'id','free',x->'free') order by ord,part),'[]'::jsonb)
        into v_lines from portions;
    end if;
    if exists(select 1 from jsonb_array_elements(p_regular_lines) r join jsonb_array_elements(v_lines) b
      on public.normalize_barcode(r->>'barcode')=b->>'barcode'
         and (r->>'quantity')::numeric=(b->>'quantity')::numeric and (r->>'selling_price')::numeric=(b->>'selling_price')::numeric) then
      raise exception 'An identical regular line cannot also be a bundle component; record it on a separate invoice.';
    end if;
    select sum((x->>'selling_price')::numeric*(x->>'quantity')::integer) into v_total from jsonb_array_elements(v_lines) x;
    if v_total is distinct from p_bundle_total then raise exception 'Bundle price allocation did not balance.'; end if;
    v_all_lines := v_all_lines || v_lines;
    v_groups := v_groups || jsonb_build_array(jsonb_build_object(
      'promotion', to_jsonb(v_promo), 'total', p_bundle_total, 'lines', v_lines, 'group_id', v_saved_group_id));
  end loop;
  -- The normal sale writer rebuilds the lines. Remove their links under the sale lock and restore them in this transaction.
  if jsonb_array_length(v_previous_groups)>0 then
    delete from public.sale_promotion_lines where sale_id=p_sale_id;
    delete from public.sale_promotion_groups where sale_id=p_sale_id;
  end if;
  v_sale := public.save_sale_with_delivery(p_customer_name,p_invoice_number,p_sold_on,
    v_all_lines||p_regular_lines,p_sale_id,p_payment_mode,p_city,p_barangay,p_serials,p_reconcile,p_fulfillment_method,p_dg_amount);
  if jsonb_array_length(v_previous_groups)>0 then
    update public.sale_edit_history
      set previous_values=previous_values||v_previous_address||jsonb_build_object(
        'promotion_groups',v_previous_groups,'serials',v_previous_serials)
      where sale_id=v_sale and not (id=any(v_previous_history));
  end if;
  for v_bundle in select value from jsonb_array_elements(v_groups) loop
    v_promo := jsonb_populate_record(null::public.reviewed_promotions, v_bundle->'promotion');
    p_bundle_total := (v_bundle->>'total')::numeric;
    v_lines := v_bundle->'lines';
    insert into public.sale_promotion_groups(id,sale_id,promotion_id,barcode,description,bundle_total,source_snapshot)
    values(coalesce((v_bundle->>'group_id')::uuid,gen_random_uuid()),v_sale,v_promo.id,v_promo.barcode,
      v_promo.description,p_bundle_total,to_jsonb(v_promo)) returning id into v_group;
    for v_line in select value from jsonb_array_elements(v_lines) loop
      select l.id into v_line_id from public.sale_lines l
        where l.sale_id=v_sale and l.barcode=v_line->>'barcode'
          and l.quantity=(v_line->>'quantity')::integer and l.selling_price=(v_line->>'selling_price')::numeric
          and not exists(select 1 from public.sale_promotion_lines p where p.line_id=l.id)
        order by l.id limit 1;
      if v_line_id is null then raise exception 'Unable to associate every bundle component with its sale line.'; end if;
      insert into public.sale_promotion_lines(group_id,sale_id,line_id,component_id,free)
      values(v_group,v_sale,v_line_id,v_line->>'component_id',(v_line->>'free')::boolean);
    end loop;
  end loop;
  return v_sale;
end $function$
;
insert into public.dealers values('00000000-0000-0000-0000-000000000001');
insert into public.branches values
 ('00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000001','STG'),
 ('00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000001','CAU');
insert into public.profiles values
 ('00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','manager',true),
 ('00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','ps',true),
 ('00000000-0000-0000-0000-000000000023','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000012','ps',true);
insert into public.products(dealer_id,branch_id,barcode,active,srp) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000528',true,249.95),
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000529',true,59.95);

insert into public.payment_modes values('00000000-0000-0000-0000-000000000001','CASH'),('00000000-0000-0000-0000-000000000001','Credit Card');
insert into public.inventory_snapshots values('00000000-0000-0000-0000-000000000051',now());
insert into public.inventory_stock values
 ('00000000-0000-0000-0000-000000000011','00000528','00000000-0000-0000-0000-000000000051',2,true),
 ('00000000-0000-0000-0000-000000000011','00000529','00000000-0000-0000-0000-000000000051',2,false);
insert into public.inventory_serials values
 ('00000000-0000-0000-0000-000000000011','00000528','SYNTHETIC-SERIAL-A',current_date,'available'),
 ('00000000-0000-0000-0000-000000000011','00000528','SYNTHETIC-SERIAL-B',current_date,'available');
