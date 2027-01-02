-- Candidate release: non-serialized inventory shortages must not block actual new sales.
-- Apply after sale-stock-entry-exception and promotion-quantity-late-sale-release.
-- Historical explicit zero-stock exceptions remain fully unallocated.
begin;
alter table public.sale_stock_entry_exceptions
  add column if not exists allocated_quantity integer not null default 0,
  add column if not exists available_at_entry integer;
do $constraint$
begin
  if not exists(select 1 from pg_constraint where conrelid='public.sale_stock_entry_exceptions'::regclass
    and conname='sale_stock_exception_allocated_check') then
    alter table public.sale_stock_entry_exceptions add constraint sale_stock_exception_allocated_check
      check (allocated_quantity>=0 and allocated_quantity<quantity and (available_at_entry is null or available_at_entry>=0));
  end if;
end $constraint$;
do $patch$
declare v_def text; v_old text; v_new text;
begin
  select replace(pg_get_functiondef('public.inventory_apply_sale(uuid,jsonb,boolean)'::regprocedure), E'\r\n', E'\n') into v_def;
  if position('automatic stock shortage v1' in v_def)>0 then return; end if;
  v_old := $old$  v_current integer; v_delta integer; v_status text; v_date date; v_test boolean;$old$;
  v_new := $new$  v_current integer; v_delta integer; v_status text; v_date date; v_test boolean; v_exception_allocated integer;$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected public.inventory_apply_sale anchor 1; release stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$    if exists(select 1 from public.sale_stock_entry_exceptions e
      where e.sale_id=p_sale and e.branch_id=s.branch_id and e.barcode=code) then
      if exists(select 1 from public.inventory_sale_allocations
        where sale_id=p_sale and barcode=code) then
        raise exception 'A received-and-sold exception cannot also have a stock allocation.';
      end if;
      continue;
    end if;$old$;
  v_new := $new$    -- automatic stock shortage v1: preserve the recorded sale quantity, allocate
    -- only verifiable stock, and leave unallocated units out of snapshot deductions.
    select e.allocated_quantity into v_exception_allocated from public.sale_stock_entry_exceptions e
      where e.sale_id=p_sale and e.branch_id=s.branch_id and e.barcode=code;
    if found then
      if v_exception_allocated=0 then
        if exists(select 1 from public.inventory_sale_allocations
          where sale_id=p_sale and barcode=code) then
          raise exception 'A fully unallocated received-and-sold exception cannot also have a stock allocation.';
        end if;
        continue;
      end if;
      if stock.barcode is null or stock.serialized then
        raise exception 'The inventory classification of this shortage sale changed. Reconcile inventory before editing.';
      end if;
      desired:=case when coalesce(v_test,false) then 0 else v_exception_allocated end;
    end if;$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected public.inventory_apply_sale anchor 2; release stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end $patch$;

do $patch$
declare v_def text; v_old text; v_new text;
begin
  select replace(pg_get_functiondef('public.save_inventory_sale(text,text,date,jsonb,uuid,text,text,text,jsonb,boolean)'::regprocedure), E'\r\n', E'\n') into v_def;
  if position('automatic stock shortage v1' in v_def)>0 then return; end if;
  v_old := $old$  if p_sale_id is null and exists(
    select 1 from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry'
  ) and exists ($old$;
  v_new := $new$  if p_sale_id is null and exists ($new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected duplicate-invoice guard; release stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$  if exists(
    select 1 from public.sale_stock_entry_exceptions e where e.sale_id=v_id$old$;
  v_new := $new$  -- automatic stock shortage v1: evaluate persisted, authorized lines under
  -- the existing branch lock. Do not trust the browser's inventory quantity.
  if p_sale_id is null then
    insert into public.sale_stock_entry_exceptions
      (sale_id,branch_id,barcode,quantity,confirmed_by,allocated_quantity,available_at_entry)
    select v_id,v_branch,l.barcode,l.qty,auth.uid(),least(l.qty,greatest(coalesce(st.quantity,0),0)),st.quantity
      from (select barcode,sum(quantity)::integer qty from public.sale_lines where sale_id=v_id group by barcode) l
      left join public.inventory_stock st on st.branch_id=v_branch and st.barcode=l.barcode
      join public.sales s on s.id=v_id
      join public.profiles p on p.id=s.ps_id
      where (st.barcode is null or not st.serialized)
        and (st.barcode is null or st.quantity<l.qty)
        and not exists(select 1 from public.sale_serials ss where ss.sale_id=v_id and ss.barcode=l.barcode)
        and not (public.is_test_sale(s.customer_name,s.invoice_number) or public.is_test_profile(p.full_name,p.login_id))
      on conflict(sale_id,barcode) do nothing;
  end if;
  if exists(
    select 1 from public.sale_stock_entry_exceptions e where e.sale_id=v_id$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected public.save_inventory_sale anchor 1; release stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end $patch$;

notify pgrst,'reload schema';
commit;
