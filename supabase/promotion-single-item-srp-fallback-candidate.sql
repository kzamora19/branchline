-- Staging candidate only. No catalog or sales-data mutation.
DO $check$ BEGIN
IF md5(pg_get_functiondef('public.review_priced_promotion(uuid,text,text,date,date,boolean,text,integer,text,jsonb,numeric,numeric)'::regprocedure)) <> 'f16ccea678a0c57c9f8d9b5deec2d770'
OR md5(pg_get_functiondef('public.review_promotion(uuid,text,text,date,date,boolean,text,integer,text,jsonb)'::regprocedure)) <> 'e4de51dd4dbf4bc95950ff3995aa2a26'
OR md5(pg_get_functiondef('branchline_private.save_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,uuid,boolean)'::regprocedure)) <> 'c44fcc423d9198e92d23c0325496b7c2' THEN RAISE EXCEPTION 'Baseline changed; review candidate before applying'; END IF; END $check$;
CREATE OR REPLACE FUNCTION public.review_priced_promotion(p_branch uuid, p_barcode text, p_description text, p_valid_from date, p_valid_to date, p_price_conflict boolean, p_source_name text, p_source_page integer, p_source_excerpt text, p_components jsonb, p_memo_srp numeric, p_tag_price numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_dealer uuid;
  v_id uuid;
  v_component jsonb;
  v_code text;
  v_qty integer;
  v_free boolean;
  v_srp numeric;
  v_paid_weight numeric:=0;
  v_components jsonb:='[]'::jsonb;
  v_ids text[]:='{}';
begin
  if (p_tag_price is not null and (p_tag_price < 0 or p_tag_price > 9999999999.99
    or p_tag_price in ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)
    or p_tag_price <> round(p_tag_price,2)))
    or (p_memo_srp is not null and (p_memo_srp < 0 or p_memo_srp > 9999999999.99
      or p_memo_srp in ('NaN'::numeric,'Infinity'::numeric,'-Infinity'::numeric)
      or p_memo_srp <> round(p_memo_srp,2))) then
    raise exception 'Enter a valid memo tag price and, if supplied, memo SRP.';
  end if;
  if p_branch is null or not public.can_manage_branch(p_branch) then
    raise exception 'An assigned manager, district manager or administrator must review this promotion.';
  end if;
  select dealer_id into v_dealer from public.branches where id=p_branch;
  if not found or not public.is_dealer_member(v_dealer) then raise exception 'The promotion branch is unavailable.'; end if;
  if p_barcode is null or length(btrim(p_barcode)) not between 1 and 80
    or p_description is null or length(btrim(p_description)) not between 1 and 500
    or p_price_conflict is null or p_source_name is null or length(btrim(p_source_name)) not between 1 and 255
    or p_source_page is null or p_source_page not between 1 and 100
    or p_source_excerpt is null or length(btrim(p_source_excerpt)) not between 1 and 4000
    or (p_valid_from is not null and not isfinite(p_valid_from))
    or (p_valid_to is not null and not isfinite(p_valid_to))
    or (p_valid_from is not null and p_valid_to is not null and p_valid_to<p_valid_from) then
    raise exception 'Enter a promotion barcode, description, source evidence, valid dates and price-conflict status.';
  end if;
  if p_components is null or jsonb_typeof(p_components) is distinct from 'array' then
    raise exception 'Provide reviewed bundle components.';
  end if;
  if jsonb_array_length(p_components) not between 1 and 100 then raise exception 'Provide 1 to 100 reviewed bundle components.'; end if;
  for v_component in select value from jsonb_array_elements(p_components) loop
    if jsonb_typeof(v_component) is distinct from 'object'
      or jsonb_typeof(v_component->'id') is distinct from 'string'
      or length(btrim(v_component->>'id')) not between 1 and 80
      or jsonb_typeof(v_component->'barcode') is distinct from 'string'
      or jsonb_typeof(v_component->'quantity') is distinct from 'number'
      or (v_component->>'quantity') !~ '^[1-9][0-9]{0,5}$'
      or jsonb_typeof(v_component->'free') is distinct from 'boolean' then
      raise exception 'Each component needs a unique ID, product barcode, positive whole quantity and paid/free status.';
    end if;
    if btrim(v_component->>'id')=any(v_ids) then raise exception 'Component IDs must be unique.'; end if;
    v_ids:=array_append(v_ids,btrim(v_component->>'id'));
    v_code:=public.normalize_barcode(v_component->>'barcode');
    v_qty:=(v_component->>'quantity')::integer;
    v_free:=(v_component->>'free')::boolean;
    select srp into v_srp from public.products
      where dealer_id=v_dealer and branch_id=p_branch and barcode=v_code and active;
    if not found then raise exception 'Component barcode % is not active in the branch catalog.',v_code; end if;
    -- Only a single, exact-barcode paid item may use the explicitly printed
    -- memo SRP. Bundle allocation continues to require catalog SRPs.
    if not v_free and (v_srp is null or v_srp=0)
      and jsonb_array_length(p_components)=1 and v_qty=1
      and v_code=public.normalize_barcode(p_barcode)
      and p_memo_srp>0 and p_tag_price>0 and not p_price_conflict then
      v_srp:=p_memo_srp;
    end if;
    if not v_free and v_srp is null then raise exception 'Paid component % needs a standard SRP.',v_code; end if;
    if not v_free then v_paid_weight:=v_paid_weight+v_srp*v_qty; end if;
    v_components:=v_components||jsonb_build_array(jsonb_build_object(
      'id',btrim(v_component->>'id'),'barcode',v_code,'quantity',v_qty,'free',v_free));
  end loop;
  if v_paid_weight<=0 then raise exception 'Paid components need a positive combined SRP for price allocation.'; end if;
  insert into public.reviewed_promotions(dealer_id,branch_id,barcode,description,valid_from,valid_to,price_conflict,
    source_name,source_page,source_excerpt,components,reviewed_by,memo_srp,tag_price)
  values(v_dealer,p_branch,public.normalize_barcode(p_barcode),btrim(p_description),p_valid_from,p_valid_to,
    p_price_conflict,btrim(p_source_name),p_source_page,btrim(p_source_excerpt),v_components,auth.uid(),p_memo_srp,p_tag_price)
  returning id into v_id;
  return v_id;
end $function$;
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
  v_bundle_quantity integer;
  v_saved_quantity integer;
  v_late_barcodes jsonb;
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
    v_saved_quantity := case when v_saved_group_id is null then 1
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
    if v_saved_group_id is not null and p_bundle_total=v_saved_group.bundle_total and v_bundle_quantity=v_saved_quantity then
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
        v_component := v_component || jsonb_build_object('quantity',(v_component->>'quantity')::integer*v_bundle_quantity);
        select * into v_product from public.products where dealer_id=v_promo.dealer_id
          and branch_id=v_promo.branch_id and barcode=v_component->>'barcode' and active;
        if not found then raise exception 'Bundle product % is no longer active.',v_component->>'barcode'; end if;
        if v_saved_group_id is not null then
          select min(l.srp) into v_product.srp
          from public.sale_promotion_lines pl join public.sale_lines l on l.id=pl.line_id
          where pl.group_id=v_saved_group_id and pl.sale_id=p_sale_id and pl.component_id=v_component->>'id';
        end if;
        -- Existing invoice edits retain the saved sale-line SRP above.
        -- A new single-product promotion can use its verified memo SRP as
        -- the reference, without changing products.srp or regular sales.
        if v_saved_group_id is null and (v_product.srp is null or v_product.srp=0)
          and jsonb_array_length(v_promo.components)=1
          and (v_promo.components->0->>'quantity')::integer=1
          and not (v_component->>'free')::boolean
          and v_product.barcode=public.normalize_barcode(v_promo.barcode)
          and v_promo.memo_srp>0 and v_promo.memo_srp<=9999999999.99
          and v_promo.memo_srp=round(v_promo.memo_srp,2)
          and v_promo.tag_price>0 and not v_promo.price_conflict then
          v_product.srp:=v_promo.memo_srp;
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
    if jsonb_array_length(v_late_barcodes)>0 then
      select jsonb_agg(case when v_late_barcodes ? (l->>'barcode')
        then l||jsonb_build_object('received_and_sold_before_stock_entry',true) else l end order by ord)
        into v_lines from jsonb_array_elements(v_lines) with ordinality a(l,ord);
    end if;
    v_all_lines := v_all_lines || v_lines;
    v_groups := v_groups || jsonb_build_array(jsonb_build_object(
      'promotion', to_jsonb(v_promo)||jsonb_build_object('bundle_quantity',v_bundle_quantity), 'total', p_bundle_total, 'lines', v_lines, 'group_id', v_saved_group_id));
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
      v_promo.description,p_bundle_total,v_bundle->'promotion') returning id into v_group;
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
end $function$;
CREATE OR REPLACE FUNCTION public.promotion_single_item_srp_capability()
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'pg_catalog','public'
AS $cap$ SELECT CASE WHEN auth.uid() IS NOT NULL AND EXISTS
(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND active AND role='admin') THEN 1 ELSE 0 END $cap$;
REVOKE ALL ON FUNCTION public.promotion_single_item_srp_capability() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promotion_single_item_srp_capability() TO authenticated;
