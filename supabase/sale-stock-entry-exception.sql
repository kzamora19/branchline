-- Candidate migration. Apply only after isolated verification against the
-- intended release database, including returns, deletes, imports and replay.
begin;

create table public.sale_stock_entry_exceptions (
  sale_id uuid not null,
  branch_id uuid not null,
  barcode text not null,
  quantity integer not null check (quantity>0),
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default now(),
  primary key (sale_id, barcode)
);

-- Retain the declaration if the invoice is later deleted.
alter table public.sale_stock_entry_exceptions enable row level security;
revoke all on public.sale_stock_entry_exceptions from public, anon, authenticated;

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
    if exists(select 1 from public.sale_stock_entry_exceptions e
      where e.sale_id=p_sale and e.branch_id=s.branch_id and e.barcode=code) then
      if exists(select 1 from public.inventory_sale_allocations
        where sale_id=p_sale and barcode=code) then
        raise exception 'A received-and-sold exception cannot also have a stock allocation.';
      end if;
      continue;
    end if;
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
  if p_sale_id is null and exists(
    select 1 from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry'
  ) and exists (
    select 1 from public.sales s where s.branch_id=v_branch
      and lower(btrim(s.invoice_number))=lower(btrim(p_invoice_number))
  ) then raise exception 'This invoice already exists. Verify the existing sale before retrying.'
    using errcode='23505';
  end if;
  v_id:=public.save_ps_sale(p_customer_name,p_invoice_number,p_sold_on,p_lines,p_sale_id,p_payment_mode);
  perform public.save_sale_extras(v_id,p_city,p_barangay,p_serials);
  -- The existing writer has authorized the actor and saved the invoice in this transaction.
  if exists(select 1 from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry') then
    if p_sale_id is not null or exists(
      select 1 from jsonb_array_elements(p_lines) l
      where l ? 'received_and_sold_before_stock_entry'
        and (l->'received_and_sold_before_stock_entry' is distinct from 'true'::jsonb
          or not exists(select 1 from public.inventory_stock st
            where st.branch_id=v_branch and st.barcode=public.normalize_barcode(l->>'barcode')
              and not st.serialized and st.quantity=0)
          or exists(select 1 from jsonb_array_elements(p_serials) u
            where u->>'barcode'=public.normalize_barcode(l->>'barcode'))
          or (select count(*) from jsonb_array_elements(p_lines) same
            where public.normalize_barcode(same->>'barcode')=public.normalize_barcode(l->>'barcode'))<>1)
    ) then
      raise exception 'The received-and-sold exception requires a new invoice, a zero-stock non-serialized item, and one line per barcode.';
    end if;
    insert into public.sale_stock_entry_exceptions(sale_id, branch_id, barcode, quantity, confirmed_by)
    select v_id, v_branch, public.normalize_barcode(l->>'barcode'), (l->>'quantity')::integer, auth.uid()
    from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry';
  end if;
  if exists(
    select 1 from public.sale_stock_entry_exceptions e where e.sale_id=v_id
      and ((select coalesce(sum(quantity),0) from public.sale_lines
           where sale_id=v_id and barcode=e.barcode)<>e.quantity
           or exists(select 1 from public.sale_serials where sale_id=v_id and barcode=e.barcode))
  ) then raise exception 'The quantity and serials of a received-and-sold exception cannot be changed through sale editing.'; end if;
  perform public.inventory_apply_sale(v_id,v_before,coalesce(p_reconcile,false));
  return v_id;
end;
$function$;

commit;
