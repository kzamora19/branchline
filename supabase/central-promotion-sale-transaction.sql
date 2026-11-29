-- Sales Tracker central promotion transaction, only after the consumer foundation.
-- No migrations applied to production. Requires a trusted PTG service bridge.
-- Match records contain catalog links, not authoritative promotion prices.
create table public.central_promotion_sale_tickets (
 id uuid primary key,
 actor_id uuid not null references public.profiles(id) on delete restrict,
 branch_id uuid not null references public.branches(id) on delete restrict,
 central_offer_id uuid not null,
 central_memo_id uuid not null,
 source_digest text not null check(source_digest ~ '^[0-9a-f]{64}$'),
 sold_on date not null,
 expires_at timestamptz not null,
 source_snapshot jsonb not null check(jsonb_typeof(source_snapshot)='object'),
 components jsonb not null check(jsonb_typeof(components)='array' and jsonb_array_length(components) between 1 and 100),
 consumed_sale_id uuid references public.sales(id) on delete restrict,
 request_hash text,
 check((consumed_sale_id is null)=(request_hash is null))
);
alter table public.central_promotion_sale_tickets enable row level security;
revoke all on public.central_promotion_sale_tickets from public,anon,authenticated;
grant select,insert on public.central_promotion_sale_tickets to service_role;

-- Branch manager's explicit source-to-catalog review, with price-independent
-- matching and no automatic assumptions about freebie or bundle composition.
create function public.central_promotion_review_match(p_offer uuid,p_branch uuid,p_digest text,p_components jsonb,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.profiles%rowtype; prior public.central_promotion_branch_matches%rowtype;
 c jsonb; normalized jsonb:='[]'; ids text[]:='{}'; product public.products%rowtype;
 v_id text; v_barcode text; v_qty int; v_free boolean; weight numeric:=0;
begin
 select * into a from public.profiles where id=auth.uid() and active and role in ('manager','district_manager','admin');
 if not found or p_offer is null or not public.can_manage_branch(p_branch) or not exists(
   select 1 from public.branches b where b.id=p_branch and b.dealer_id=a.dealer_id) then
  raise exception 'Assigned branch manager review required.';
 end if;
 if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or length(btrim(coalesce(p_note,''))) not between 1 and 1000
   or jsonb_typeof(p_components) is distinct from 'array' then raise exception 'Verified source and reviewed components required.';end if;
 if jsonb_array_length(p_components) not between 1 and 100 then raise exception 'Provide 1–100 reviewed components.';end if;
 perform public.inventory_lock(p_branch);
 for c in select value from jsonb_array_elements(p_components) loop
  if jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(c->'id') is distinct from 'string'
   or jsonb_typeof(c->'barcode') is distinct from 'string' or jsonb_typeof(c->'quantity') is distinct from 'number'
   or (c->>'quantity') !~ '^[1-9][0-9]{0,5}$' or jsonb_typeof(c->'free') is distinct from 'boolean' then raise exception 'Invalid reviewed component.';end if;
  v_id:=btrim(c->>'id');v_barcode:=public.normalize_barcode(c->>'barcode');v_qty:=(c->>'quantity')::int;v_free:=(c->>'free')::boolean;
  if length(v_id) not between 1 and 80 or v_id=any(ids) then raise exception 'Unique component identifiers required.';end if;
  ids:=array_append(ids,v_id);
  select * into product from public.products where dealer_id=a.dealer_id and branch_id=p_branch and barcode=v_barcode and active;
  if not found or product.srp is null or product.srp<0 then raise exception 'Reviewed product is not active or lacks standard SRP: %',v_barcode;end if;
  if not v_free then weight:=weight+product.srp*v_qty;end if;
  normalized:=normalized||jsonb_build_array(jsonb_build_object('id',v_id,'barcode',v_barcode,'quantity',v_qty,'free',v_free));
 end loop;
 if weight<=0 then raise exception 'Paid products require positive combined SRP.';end if;
 select * into prior from public.central_promotion_branch_matches where central_offer_id=p_offer and branch_id=p_branch for update;
 insert into public.central_promotion_branch_matches(central_offer_id,branch_id,dealer_id,source_digest,source_review_note,components,reviewed_by)
 values(p_offer,p_branch,a.dealer_id,p_digest,btrim(p_note),normalized,a.id)
 on conflict(central_offer_id,branch_id) do update set source_digest=excluded.source_digest,source_review_note=excluded.source_review_note,
 components=excluded.components,reviewed_by=excluded.reviewed_by,reviewed_at=now(),revoked_at=null,revoked_by=null;
 insert into public.central_promotion_match_audit(central_offer_id,branch_id,actor_id,action,previous_match,next_match)
 values(p_offer,p_branch,a.id,case when prior.central_offer_id is null then 'review' else 'replace' end,
 case when prior.central_offer_id is null then null else to_jsonb(prior) end,jsonb_build_object('components',normalized,'digest',p_digest,'note',p_note));
 return jsonb_build_object('offer_id',p_offer,'branch_id',p_branch,'components',normalized);
end;$$;
revoke all on function public.central_promotion_review_match(uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.central_promotion_review_match(uuid,uuid,text,jsonb,text) to authenticated;

create function public.central_promotion_revoke_match(p_offer uuid,p_branch uuid,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare a public.profiles%rowtype; prior public.central_promotion_branch_matches%rowtype;
begin
 select * into a from public.profiles where id=auth.uid() and active and role in ('manager','district_manager','admin');
 if not found or not public.can_manage_branch(p_branch) or length(btrim(coalesce(p_reason,''))) not between 1 and 1000
 or not exists(select 1 from public.branches b where b.id=p_branch and b.dealer_id=a.dealer_id) then raise exception 'Assigned manager and documented reason required.';end if;
 perform public.inventory_lock(p_branch);
 select * into prior from public.central_promotion_branch_matches where central_offer_id=p_offer and branch_id=p_branch and revoked_at is null for update;
 if not found then return false;end if;
 update public.central_promotion_branch_matches set revoked_at=now(),revoked_by=a.id where central_offer_id=p_offer and branch_id=p_branch;
 insert into public.central_promotion_match_audit(central_offer_id,branch_id,actor_id,action,previous_match,next_match)
 values(p_offer,p_branch,a.id,'revoke',to_jsonb(prior),jsonb_build_object('reason',btrim(p_reason)));
 return true;
end;$$;
revoke all on function public.central_promotion_revoke_match(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.central_promotion_revoke_match(uuid,uuid,text) to authenticated;

-- Trusted server installs only an authorization already issued by PTG; never
-- accept price, components or identity from a browser as an authorization.
create function public.central_promotion_install_ticket(p_branch uuid,p_authorization jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.profiles%rowtype; m public.central_promotion_branch_matches%rowtype;
 b public.branches%rowtype; c jsonb; ticket uuid; exp timestamptz; sold date; digest text; offer uuid; memo uuid; price numeric; prior public.central_promotion_sale_tickets%rowtype;
begin
 if jsonb_typeof(p_authorization) is distinct from 'object' then raise exception 'Trusted authorization required.';end if;
 c:=p_authorization->'candidate';ticket:=(p_authorization->>'ticket_id')::uuid;exp:=(p_authorization->>'expires_at')::timestamptz;sold:=(p_authorization->>'sold_on')::date;
 digest:=p_authorization->>'source_digest';offer:=(c->>'offer_id')::uuid;memo:=(c->>'memo_id')::uuid;price:=(c->>'tag_price')::numeric;
 if ticket is null or offer is null or memo is null or digest is null or digest !~ '^[0-9a-f]{64}$'
 or exp is null or exp<=now() or exp>now()+interval '2 minutes'
 or sold is distinct from (now() at time zone 'Asia/Manila')::date or jsonb_typeof(c) is distinct from 'object'
 or (c->>'price_conflict')::boolean is distinct from false or price is null or price not between .01 and 9999999999.99 or price<>round(price,2)
 or (c->>'valid_from')::date is null or (c->>'valid_to')::date is null or sold not between (c->>'valid_from')::date and (c->>'valid_to')::date
 or nullif(btrim(c->>'barcode'),'') is null or length(btrim(coalesce(c->>'description',''))) not between 1 and 500
 or length(btrim(coalesce(c->>'source_file',''))) not between 1 and 255
 or (c->>'source_page')::int is null or (c->>'source_page')::int not between 1 and 100
 or length(btrim(coalesce(c->>'source_excerpt',''))) not between 1 and 4000 then raise exception 'Invalid or expired central authorization.';end if;
 -- Preserve exact source identity and selling amount without copying cash,
 -- installment terms or raw price-bearing excerpts into readable sale history.
 c:=jsonb_build_object('offer_id',offer,'memo_id',memo,'barcode',c->>'barcode','description',c->>'description',
 'valid_from',c->>'valid_from','valid_to',c->>'valid_to','tag_price',price,'memo_srp',(c->>'memo_srp')::numeric,
 'campaign',c->>'campaign','source_file',c->>'source_file','source_page',(c->>'source_page')::int,
 'source_excerpt','Central source SHA-256 '||digest||', page '||(c->>'source_page'),'price_conflict',false);
 select * into a from public.profiles where id=(p_authorization->>'actor_id')::uuid and active and role='ps' and branch_id=p_branch;
 if not found then raise exception 'Active assigned product specialist required.';end if;
 select * into b from public.branches where id=p_branch and dealer_id=a.dealer_id and code=p_authorization->>'branch_code';
 if not found then raise exception 'Canonical branch mismatch.';end if;
 select * into m from public.central_promotion_branch_matches where central_offer_id=offer and branch_id=p_branch and dealer_id=a.dealer_id and source_digest=digest and revoked_at is null;
 if not found then raise exception 'Manager-reviewed branch catalog match required.';end if;
 insert into public.central_promotion_sale_tickets(id,actor_id,branch_id,central_offer_id,central_memo_id,source_digest,sold_on,expires_at,source_snapshot,components)
 values(ticket,a.id,p_branch,offer,memo,digest,sold,exp,c,m.components) on conflict(id) do nothing;
 select * into strict prior from public.central_promotion_sale_tickets where id=ticket;
 if (prior.actor_id,prior.branch_id,prior.central_offer_id,prior.central_memo_id,prior.source_digest,prior.sold_on,prior.expires_at,prior.source_snapshot,prior.components)
 is distinct from (a.id,p_branch,offer,memo,digest,sold,exp,c,m.components) then raise exception 'Ticket identity cannot be changed.';end if;
 return jsonb_build_object('ticket_id',ticket,'expires_at',exp,'consumed',prior.consumed_sale_id is not null);
end;$$;
revoke all on function public.central_promotion_install_ticket(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.central_promotion_install_ticket(uuid,jsonb) to service_role;

-- New invoices only. Existing edit/return paths continue to operate on their
-- immutable group snapshots. Local reviewed_promotions rows are created only
-- within an actual sale, then retired in that same transaction: no branch-wide
-- copied active price list. Any failure rolls back inventory, invoice and refs.
create function public.save_central_promotion_sales(p_bundles jsonb,p_customer_name text,p_invoice_number text,p_sold_on date,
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
  if t.expires_at<=now() then raise exception 'Central authorization expired. Refresh the promotion.';end if;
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
revoke all on function public.save_central_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric) from public,anon,authenticated;
grant execute on function public.save_central_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric) to authenticated;
notify pgrst,'reload schema';

-- An uncertain response can be checked by the original actor without exposing
-- another account's authorization or any confidential source pricing.
create function public.central_promotion_ticket_status(p_ticket uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare t public.central_promotion_sale_tickets%rowtype;
begin
 select q.* into t from public.central_promotion_sale_tickets q join public.profiles a on a.id=q.actor_id
  where q.id=p_ticket and a.id=auth.uid() and a.active and a.role='ps' and a.branch_id=q.branch_id;
 if not found then return jsonb_build_object('found',false);end if;
 return jsonb_build_object('found',true,'ticket_id',t.id,'expires_at',t.expires_at,'sale_id',t.consumed_sale_id,'expired',t.expires_at<=now());
end;$$;
revoke all on function public.central_promotion_ticket_status(uuid) from public,anon,authenticated;
grant execute on function public.central_promotion_ticket_status(uuid) to authenticated;
notify pgrst,'reload schema';
