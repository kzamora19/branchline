-- Candidate-only release preparation. Apply to a disposable Sales Tracker database
-- after the existing sale writer and access policies. Never execute against production
-- until the owner approves the separately validated release.
create schema if not exists branchline_private;
create table if not exists branchline_private.sale_write_receipts (
 actor_id uuid not null, request_id uuid not null, dealer_id uuid not null,
 branch_id uuid not null, actor_role text not null, request_hash bytea not null,
 sale_id uuid not null, created_at timestamptz not null default now(),
 primary key(actor_id,request_id)
);
alter table branchline_private.sale_write_receipts enable row level security;
revoke all on branchline_private.sale_write_receipts from public, anon, authenticated;
create or replace function public.branchline_save_sale_once(
 p_request_id uuid, p_payload jsonb, p_expected_updated_at timestamptz default null
) returns uuid language plpgsql security definer set search_path='' as $function$
declare
 v_actor public.profiles%rowtype; v_receipt branchline_private.sale_write_receipts%rowtype;
 v_target uuid; v_branch uuid; v_saved uuid; v_hash bytea; v_invoice text; v_actual timestamptz;
 v_operation text; v_signature text;
begin
 if auth.uid() is null or p_request_id is null or jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception using errcode='22023',message='Authenticated sale receipt request required';
 end if;
 select * into v_actor from public.profiles where id=auth.uid() and active;
 if not found then raise exception using errcode='42501',message='Active account required'; end if;
 v_operation:=coalesce(p_payload->>'_operation','save_sale_with_delivery');
 v_signature:=case v_operation
  when 'save_sale_with_delivery' then 'public.save_sale_with_delivery(text,text,date,jsonb,uuid,text,text,text,jsonb,boolean,text,numeric)'
  when 'save_promotion_sale' then 'public.save_promotion_sale(uuid,numeric,boolean,text,text,date,jsonb,text,text,text,jsonb,text,numeric)'
  when 'save_promotion_sales' then 'public.save_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric)'
  when 'edit_sale_with_promotions' then 'public.edit_sale_with_promotions(uuid,jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,boolean)'
  when 'update_bundle_sale' then 'public.update_bundle_sale(uuid,timestamptz,jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,boolean)'
  else null end;
 if v_signature is null or to_regprocedure(v_signature) is null or
    not coalesce(has_function_privilege('authenticated',to_regprocedure(v_signature),'EXECUTE'),false) then
  raise exception using errcode='42501',message='Sale writer unavailable to authenticated users';
 end if;
 v_target:=(p_payload->>'p_sale_id')::uuid;
 if (v_operation in ('save_promotion_sale','save_promotion_sales') and v_target is not null) or
    (v_operation in ('edit_sale_with_promotions','update_bundle_sale') and v_target is null) then
  raise exception using errcode='22023',message='Sale operation and target do not match';end if;
 v_invoice:=lower(btrim(coalesce(p_payload->>'p_invoice_number','')));
 if v_invoice='' then raise exception using errcode='22023',message='Invoice identity required';end if;
 if v_target is null then v_branch:=v_actor.branch_id;
 else
  select branch_id into v_branch from public.sales where id=v_target and dealer_id=v_actor.dealer_id;
 end if;
 if v_branch is null or not coalesce(public.can_access_branch(v_branch),false) then
  raise exception using errcode='42501',message='Sale branch not accessible';
 end if;
 v_hash:=sha256(convert_to(jsonb_build_array(p_payload,extract(epoch from p_expected_updated_at))::text,'UTF8'));
 perform pg_advisory_xact_lock(hashtextextended('branchline-sale-receipt:'||v_actor.id::text||':'||p_request_id::text,0));
 select * into v_receipt from branchline_private.sale_write_receipts where actor_id=v_actor.id and request_id=p_request_id;
 if found then
  if (v_receipt.dealer_id,v_receipt.branch_id,v_receipt.actor_role) is distinct from
     (v_actor.dealer_id,v_branch,v_actor.role) then raise exception using errcode='42501',message='Sale receipt scope changed';end if;
  if v_receipt.request_hash is distinct from v_hash then raise exception using errcode='22023',message='Existing sale receipt has different details. Review the original invoice before changing it.';end if;
  if not exists(select 1 from public.sales where id=v_receipt.sale_id and dealer_id=v_actor.dealer_id and branch_id=v_branch) then
   raise exception using errcode='P0001',message='Original sale receipt requires reconciliation';end if;
  return v_receipt.sale_id;
 end if;
 -- Same branch-level inventory lock as the existing sale writer: check and write
 -- are in one transaction, including the receipt and dependent stock changes.
 perform public.inventory_lock(v_branch);
 if v_target is null then
  if exists(select 1 from public.sales where dealer_id=v_actor.dealer_id and branch_id=v_branch and lower(btrim(invoice_number))=v_invoice) then
   raise exception using errcode='23505',message='Invoice already exists in this branch. Verify the original sale.';
  end if;
 else
  select updated_at into v_actual from public.sales where id=v_target and dealer_id=v_actor.dealer_id and branch_id=v_branch for update;
  if not found or v_actual is distinct from p_expected_updated_at then
   raise exception using errcode='40001',message='Sale changed. Reload and review before editing.';
  end if;
 end if;
 -- Fixed dispatch, no dynamic SQL or caller-selected function names.
 case v_operation
 when 'save_sale_with_delivery' then
 v_saved:=public.save_sale_with_delivery(
  p_payload->>'p_customer_name',p_payload->>'p_invoice_number',(p_payload->>'p_sold_on')::date,
  p_payload->'p_lines',v_target,p_payload->>'p_payment_mode',p_payload->>'p_city',p_payload->>'p_barangay',
  coalesce(p_payload->'p_serials','[]'::jsonb),coalesce((p_payload->>'p_reconcile')::boolean,false),
  p_payload->>'p_fulfillment_method',(p_payload->>'p_dg_amount')::numeric);
 when 'save_promotion_sale' then
  v_saved:=public.save_promotion_sale((p_payload->>'p_promotion')::uuid,(p_payload->>'p_bundle_total')::numeric,
  coalesce((p_payload->>'p_acknowledge_warnings')::boolean,false),p_payload->>'p_customer_name',p_payload->>'p_invoice_number',(p_payload->>'p_sold_on')::date,
  p_payload->'p_regular_lines',p_payload->>'p_payment_mode',p_payload->>'p_city',p_payload->>'p_barangay',
  coalesce(p_payload->'p_serials','[]'::jsonb),p_payload->>'p_fulfillment_method',(p_payload->>'p_dg_amount')::numeric);
 when 'save_promotion_sales' then
  v_saved:=public.save_promotion_sales(p_payload->'p_bundles',p_payload->>'p_customer_name',p_payload->>'p_invoice_number',(p_payload->>'p_sold_on')::date,
  p_payload->'p_regular_lines',p_payload->>'p_payment_mode',p_payload->>'p_city',p_payload->>'p_barangay',
  coalesce(p_payload->'p_serials','[]'::jsonb),p_payload->>'p_fulfillment_method',(p_payload->>'p_dg_amount')::numeric);
 when 'edit_sale_with_promotions' then
  v_saved:=public.edit_sale_with_promotions(v_target,p_payload->'p_bundles',p_payload->>'p_customer_name',p_payload->>'p_invoice_number',(p_payload->>'p_sold_on')::date,
  p_payload->'p_regular_lines',p_payload->>'p_payment_mode',p_payload->>'p_city',p_payload->>'p_barangay',
  coalesce(p_payload->'p_serials','[]'::jsonb),p_payload->>'p_fulfillment_method',(p_payload->>'p_dg_amount')::numeric,coalesce((p_payload->>'p_reconcile')::boolean,false));
 when 'update_bundle_sale' then
  v_saved:=public.update_bundle_sale(v_target,p_expected_updated_at,p_payload->'p_bundles',p_payload->>'p_customer_name',p_payload->>'p_invoice_number',(p_payload->>'p_sold_on')::date,
  p_payload->'p_regular_lines',p_payload->>'p_payment_mode',p_payload->>'p_city',p_payload->>'p_barangay',
  coalesce(p_payload->'p_serials','[]'::jsonb),p_payload->>'p_fulfillment_method',(p_payload->>'p_dg_amount')::numeric,coalesce((p_payload->>'p_reconcile')::boolean,false));
 end case;
 if v_saved is null or not exists(select 1 from public.sales where id=v_saved and dealer_id=v_actor.dealer_id and branch_id=v_branch) then
  raise exception 'Sale writer returned no valid receipt';end if;
 insert into branchline_private.sale_write_receipts(actor_id,request_id,dealer_id,branch_id,actor_role,request_hash,sale_id)
 values(v_actor.id,p_request_id,v_actor.dealer_id,v_branch,v_actor.role,v_hash,v_saved);
 return v_saved;
end $function$;
revoke all on function public.branchline_save_sale_once(uuid,jsonb,timestamptz) from public,anon;
grant execute on function public.branchline_save_sale_once(uuid,jsonb,timestamptz) to authenticated;
