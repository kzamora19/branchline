-- Candidate release: extend existing reviewed-promotion and audited stock-exception writers.
-- Preserve installed role checks, delivery rules, replay receipts and transaction locks.
begin;
do $patch$
declare v_def text; v_old text; v_new text;
begin
  select replace(pg_get_functiondef('branchline_private.save_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,uuid,boolean)'::regprocedure), E'\r\n', E'\n') into v_def;
  if position('v_bundle_quantity' in v_def)>0 then return; end if;
  v_old := $old$  p_bundle_total numeric;$old$;
  v_new := $new$  p_bundle_total numeric;
  v_bundle_quantity integer;
  v_saved_quantity integer;
  v_late_barcodes jsonb;$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 1; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$    if v_promo.id is distinct from p_promotion or v_promo.dealer_id is distinct from v_actor.dealer_id$old$;
  v_new := $new$    v_saved_quantity := case when v_saved_group_id is null then 1
      else coalesce((v_saved_group.source_snapshot->>'bundle_quantity')::integer,1) end;
    if v_bundle ? 'bundle_quantity' and (jsonb_typeof(v_bundle->'bundle_quantity') is distinct from 'number'
      or coalesce(v_bundle->>'bundle_quantity','') !~ '^[1-9][0-9]{0,3}$') then
      raise exception 'Bundle quantity must be a positive whole number.';
    end if;
    v_bundle_quantity := coalesce((v_bundle->>'bundle_quantity')::integer,v_saved_quantity);
    if v_bundle_quantity not between 1 and 1000 then raise exception 'Bundle quantity must be between 1 and 1000.'; end if;
    if mod(p_bundle_total*100,v_bundle_quantity)<>0 then raise exception 'Bundle total must match a per-bundle price in whole cents.'; end if;
    if exists(select 1 from jsonb_array_elements(v_promo.components) c
       group by c->>'barcode' having sum((c->>'quantity')::numeric)*v_bundle_quantity>1000) then
      raise exception 'A bundle product cannot exceed 1000 units per bundle group.';
    end if;
    v_late_barcodes := coalesce(v_bundle->'late_sale_barcodes','[]'::jsonb);
    if jsonb_typeof(v_late_barcodes) is distinct from 'array' then
      raise exception 'Late-sale product confirmations must be an array.';
    end if;
    if jsonb_array_length(v_late_barcodes)>0 and p_sale_id is not null then
      raise exception 'New late-sale stock exceptions cannot be added to an existing invoice.';
    end if;
    if exists(select 1 from jsonb_array_elements(v_late_barcodes) b
      where jsonb_typeof(b) is distinct from 'string' or not exists(
        select 1 from jsonb_array_elements(v_promo.components) c where to_jsonb(c->>'barcode')=b)) then
      raise exception 'Every late-sale confirmation must identify a reviewed bundle product.';
    end if;
    if v_promo.id is distinct from p_promotion or v_promo.dealer_id is distinct from v_actor.dealer_id$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 2; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$if v_saved_group_id is not null and p_bundle_total=v_saved_group.bundle_total then$old$;
  v_new := $new$if v_saved_group_id is not null and p_bundle_total=v_saved_group.bundle_total and v_bundle_quantity=v_saved_quantity then$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 3; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$      for v_component in select value from jsonb_array_elements(v_promo.components) loop$old$;
  v_new := $new$      for v_component in select value from jsonb_array_elements(v_promo.components) loop
        v_component := v_component || jsonb_build_object('quantity',(v_component->>'quantity')::integer*v_bundle_quantity);$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 4; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$    v_all_lines := v_all_lines || v_lines;$old$;
  v_new := $new$    if jsonb_array_length(v_late_barcodes)>0 then
      select jsonb_agg(case when v_late_barcodes ? (l->>'barcode')
        then l||jsonb_build_object('received_and_sold_before_stock_entry',true) else l end order by ord)
        into v_lines from jsonb_array_elements(v_lines) with ordinality a(l,ord);
    end if;
    v_all_lines := v_all_lines || v_lines;$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 5; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$'promotion', to_jsonb(v_promo), 'total', p_bundle_total, 'lines', v_lines, 'group_id', v_saved_group_id$old$;
  v_new := $new$'promotion', to_jsonb(v_promo)||jsonb_build_object('bundle_quantity',v_bundle_quantity), 'total', p_bundle_total, 'lines', v_lines, 'group_id', v_saved_group_id$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 6; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$v_promo.description,p_bundle_total,to_jsonb(v_promo)) returning id into v_group;$old$;
  v_new := $new$v_promo.description,p_bundle_total,v_bundle->'promotion') returning id into v_group;$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected v_bundle_quantity definition, anchor 7; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end $patch$;
do $patch$
declare v_def text; v_old text; v_new text;
begin
  select replace(pg_get_functiondef('public.save_inventory_sale(text,text,date,jsonb,uuid,text,text,text,jsonb,boolean)'::regprocedure), E'\r\n', E'\n') into v_def;
  if position('confirmation for every line of that barcode' in v_def)>0 then return; end if;
  v_old := $old$or (select count(*) from jsonb_array_elements(p_lines) same
            where public.normalize_barcode(same->>'barcode')=public.normalize_barcode(l->>'barcode'))<>1)$old$;
  v_new := $new$or exists(select 1 from jsonb_array_elements(p_lines) same
            where public.normalize_barcode(same->>'barcode')=public.normalize_barcode(l->>'barcode')
              and same->'received_and_sold_before_stock_entry' is distinct from 'true'::jsonb))$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected confirmation for every line of that barcode definition, anchor 1; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$The received-and-sold exception requires a new invoice, a zero-stock non-serialized item, and one line per barcode.$old$;
  v_new := $new$The received-and-sold exception requires a new invoice, a zero-stock non-serialized item, and confirmation for every line of that barcode.$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected confirmation for every line of that barcode definition, anchor 2; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  v_old := $old$select v_id, v_branch, public.normalize_barcode(l->>'barcode'), (l->>'quantity')::integer, auth.uid()
    from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry';$old$;
  v_new := $new$select v_id, v_branch, public.normalize_barcode(l->>'barcode'), sum((l->>'quantity')::integer)::integer, auth.uid()
    from jsonb_array_elements(p_lines) l where l ? 'received_and_sold_before_stock_entry'
    group by public.normalize_barcode(l->>'barcode');$new$;
  if (length(v_def)-length(replace(v_def,v_old,'')))<>length(v_old) then raise exception 'Unexpected confirmation for every line of that barcode definition, anchor 3; migration stopped.'; end if;
  v_def := replace(v_def,v_old,v_new);
  execute v_def;
end $patch$;
notify pgrst,'reload schema';
commit;
