-- Read-only recovery receipt, serialized with the actual sale writer.
-- No ticket authorization, no new sale and no inventory modification.
create function public.central_promotion_recover_ticket(p_ticket uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.profiles%rowtype; t public.central_promotion_sale_tickets%rowtype;
begin
 select * into a from public.profiles where id=auth.uid() and active and role='ps' and branch_id is not null;
 if not found then raise exception 'Active assigned product specialist required.';end if;
 perform public.inventory_lock(a.branch_id);
 select * into t from public.central_promotion_sale_tickets where id=p_ticket and actor_id=a.id and branch_id=a.branch_id for update;
 if not found then return jsonb_build_object('found',false,'safe_to_discard',false);end if;
 return jsonb_build_object('found',true,'ticket_id',t.id,'sale_id',t.consumed_sale_id,
 'safe_to_discard',t.consumed_sale_id is null and t.expires_at<=clock_timestamp());
end;$$;
revoke all on function public.central_promotion_recover_ticket(uuid) from public,anon,authenticated;
grant execute on function public.central_promotion_recover_ticket(uuid) to authenticated;
notify pgrst,'reload schema';

-- A waiting sale must use wall-clock expiration after acquiring the branch lock.
-- Transaction-start now() could otherwise permit a request queued before expiry.
create or replace function public.save_central_promotion_sales(p_bundles jsonb,p_customer_name text,p_invoice_number text,p_sold_on date,
 p_regular_lines jsonb,p_payment_mode text,p_city text,p_barangay text,p_serials jsonb,p_fulfillment_method text,p_dg_amount numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare a public.profiles%rowtype; t public.central_promotion_sale_tickets%rowtype; m public.central_promotion_branch_matches%rowtype;
 item jsonb; c jsonb; ticket uuid; ids uuid[]:='{}'; snapshots uuid[]:='{}'; local_id uuid; sale uuid; prior_sale uuid;
 group_id uuid; v_hash text; input_bundles jsonb:='[]'; p numeric; i int; consumed_count int:=0;
begin
 select * into a from public.profiles where id=auth.uid() and active and role='ps';
 if not found or a.branch_id is null then raise exception 'An active assigned product specialist is required.';end if;
 if jsonb_typeof(p_bundles) is distinct from 'array' then raise exception 'Provide central bundle authorizations.';end if;
 if jsonb_array_length(p_bundles) not between 1 and 50 then raise exception 'Provide 1–50 bundles.';end if;
 v_hash:=encode(sha256(convert_to(jsonb_build_array(p_bundles,p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,p_city,p_barangay,p_serials,p_fulfillment_method,p_dg_amount)::text,'UTF8')),'hex');
 perform public.inventory_lock(a.branch_id);
 -- Serialize ticket consumption in stable order, after the normal inventory lock.
 for item in select value from jsonb_array_elements(p_bundles) loop
  if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'ticket_id') is distinct from 'string'
    or jsonb_typeof(item->'bundle_total') is distinct from 'number' then raise exception 'Ticket and selling amount required.';end if;
  ticket:=(item->>'ticket_id')::uuid;
  if ticket=any(ids) then raise exception 'Each one-use ticket can appear only once.';end if;ids:=array_append(ids,ticket);
 end loop;
 perform 1 from public.central_promotion_sale_tickets q where q.id=any(ids) order by q.id for update;
 for ticket in select unnest(ids) loop
  select * into t from public.central_promotion_sale_tickets where id=ticket;
  if not found or t.actor_id<>a.id or t.branch_id<>a.branch_id or t.sold_on is distinct from p_sold_on then raise exception 'Ticket belongs to another account, branch or sale date.';end if;
  if t.consumed_sale_id is not null then
   if t.request_hash is distinct from v_hash or (prior_sale is not null and prior_sale<>t.consumed_sale_id) then raise exception 'Ticket was already used for another request.';end if;
   prior_sale:=t.consumed_sale_id;consumed_count:=consumed_count+1;
  end if;
 end loop;
 if consumed_count=cardinality(ids) then return prior_sale;end if;
 if consumed_count>0 then raise exception 'Some tickets were already used. Verify the original receipt.';end if;
 if p_sold_on is distinct from (now() at time zone 'Asia/Manila')::date then raise exception 'Central authorization supports current-date sales only.';end if;
 for item in select value from jsonb_array_elements(p_bundles) loop
  ticket:=(item->>'ticket_id')::uuid; p:=(item->>'bundle_total')::numeric;
  select * into strict t from public.central_promotion_sale_tickets where id=ticket;
  c:=t.source_snapshot;
  if t.expires_at<=clock_timestamp() then raise exception 'Central authorization expired. Refresh the promotion.';end if;
  if c->>'payment_profile' is distinct from 'card_straight_tag_this_v1' or c->>'payment_mode' is distinct from 'Credit Card' or lower(btrim(coalesce(p_payment_mode,'')))<>'credit card' then raise exception 'Only the explicitly authorized straight credit card payment profile is supported.';end if;
  if p is distinct from (c->>'tag_price')::numeric then raise exception 'Selling amount differs from the authorized central Tag This amount.';end if;
  select * into m from public.central_promotion_branch_matches where central_offer_id=t.central_offer_id and branch_id=t.branch_id
   and dealer_id=a.dealer_id and source_digest=t.source_digest and revoked_at is null and components=t.components for share;
  if not found then raise exception 'Branch catalog match changed. Review before sale.';end if;
  insert into public.reviewed_promotions(dealer_id,branch_id,barcode,description,valid_from,valid_to,price_conflict,source_name,source_page,source_excerpt,components,reviewed_by,memo_srp,tag_price)
  values(a.dealer_id,a.branch_id,c->>'barcode',c->>'description',(c->>'valid_from')::date,(c->>'valid_to')::date,false,c->>'source_file',(c->>'source_page')::int,c->>'source_excerpt',t.components,m.reviewed_by,(c->>'memo_srp')::numeric,p)
  returning id into local_id;
  snapshots:=array_append(snapshots,local_id);
  input_bundles:=input_bundles||jsonb_build_array(jsonb_build_object('promotion',local_id,'bundle_total',p,'acknowledge_warnings',false));
 end loop;
 sale:=branchline_private.save_promotion_sales(input_bundles,p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,p_city,p_barangay,p_serials,p_fulfillment_method,p_dg_amount,null,false);
 for i in 1..cardinality(ids) loop
  ticket:=ids[i];local_id:=snapshots[i];
  select * into strict t from public.central_promotion_sale_tickets where id=ticket;
  select g.id into strict group_id from public.sale_promotion_groups g where g.sale_id=sale and g.promotion_id=local_id;
  insert into public.central_promotion_sale_refs(group_id,sale_id,ticket_id,local_snapshot_id,central_offer_id,central_memo_id,source_digest,source_snapshot)
  values(group_id,sale,ticket,local_id,t.central_offer_id,t.central_memo_id,t.source_digest,t.source_snapshot);
  update public.reviewed_promotions set revoked_at=now(),revoked_by=a.id where id=local_id;
  update public.central_promotion_sale_tickets set consumed_sale_id=sale,request_hash=v_hash where id=ticket;
 end loop;
 return sale;
end;$$;
notify pgrst,'reload schema';
