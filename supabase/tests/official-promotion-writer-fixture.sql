-- Disposable fixture only: read-only extracted deployed function definitions, no operational data.
CREATE OR REPLACE FUNCTION public.save_promotion_sales(p_bundles jsonb, p_customer_name text, p_invoice_number text, p_sold_on date, p_regular_lines jsonb, p_payment_mode text, p_city text, p_barangay text, p_serials jsonb, p_fulfillment_method text, p_dg_amount numeric)
 RETURNS uuid
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select branchline_private.save_promotion_sales(
    p_bundles,p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,
    p_city,p_barangay,p_serials,p_fulfillment_method,p_dg_amount,null,false)
$function$;
CREATE OR REPLACE FUNCTION public.save_promotion_sale(p_promotion uuid, p_bundle_total numeric, p_acknowledge_warnings boolean, p_customer_name text, p_invoice_number text, p_sold_on date, p_regular_lines jsonb, p_payment_mode text, p_city text, p_barangay text, p_serials jsonb, p_fulfillment_method text, p_dg_amount numeric)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select public.save_promotion_sales(
    jsonb_build_array(jsonb_build_object('promotion',p_promotion,'bundle_total',p_bundle_total,
      'acknowledge_warnings',coalesce(p_acknowledge_warnings,false))),
    p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,p_city,p_barangay,
    p_serials,p_fulfillment_method,p_dg_amount)
$function$;
CREATE OR REPLACE FUNCTION public.edit_sale_with_promotions(p_sale_id uuid, p_bundles jsonb, p_customer_name text, p_invoice_number text, p_sold_on date, p_regular_lines jsonb, p_payment_mode text, p_city text, p_barangay text, p_serials jsonb, p_fulfillment_method text, p_dg_amount numeric, p_reconcile boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_branch uuid;
begin
  if p_sale_id is null then raise exception 'Choose the sale to edit.'; end if;
  if jsonb_typeof(p_bundles) is distinct from 'array' then raise exception 'Provide the bundles for this invoice.'; end if;
  if jsonb_array_length(p_bundles)=0 then raise exception 'Provide between 1 and 50 bundles per invoice.'; end if;
  select s.branch_id into v_branch
    from public.sales s join public.profiles p on p.id=auth.uid() and p.dealer_id=s.dealer_id
    where s.id=p_sale_id and p.active and public.can_access_branch(s.branch_id);
  if not found then raise exception 'The sale is not editable by this account or assignment.'; end if;
  perform public.inventory_lock(v_branch);
  if exists(select 1 from public.sale_promotion_groups where sale_id=p_sale_id) then
    raise exception 'This invoice already has a bundle. Reopen the sale to correct it.';
  end if;
  return branchline_private.save_promotion_sales(
    p_bundles,p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,
    p_city,p_barangay,p_serials,p_fulfillment_method,p_dg_amount,p_sale_id,p_reconcile);
end
$function$;
CREATE OR REPLACE FUNCTION public.update_bundle_sale(p_sale_id uuid, p_expected_updated_at timestamp with time zone, p_bundles jsonb, p_customer_name text, p_invoice_number text, p_sold_on date, p_regular_lines jsonb, p_payment_mode text, p_city text, p_barangay text, p_serials jsonb, p_fulfillment_method text, p_dg_amount numeric, p_reconcile boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_branch uuid;
  v_updated_at timestamptz;
begin
  select s.branch_id into v_branch
    from public.sales s join public.profiles p on p.id=auth.uid() and p.dealer_id=s.dealer_id
    where s.id=p_sale_id and p.active and p.role in ('manager','district_manager','admin')
      and public.can_manage_branch(s.branch_id) and public.is_dealer_member(s.dealer_id);
  if not found then raise exception 'The sale is not editable by this account or assignment.'; end if;

  perform public.inventory_lock(v_branch);
  select s.updated_at into v_updated_at from public.sales s where s.id=p_sale_id for update;
  if not found or v_updated_at is distinct from p_expected_updated_at
    or not exists(select 1 from public.sale_promotion_groups where sale_id=p_sale_id) then
    raise exception 'This sale changed. Refresh the sales view and reopen it.';
  end if;

  return branchline_private.save_promotion_sales(
    p_bundles,p_customer_name,p_invoice_number,p_sold_on,p_regular_lines,p_payment_mode,
    p_city,p_barangay,p_serials,p_fulfillment_method,p_dg_amount,p_sale_id,p_reconcile);
end
$function$;
