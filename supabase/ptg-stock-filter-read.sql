-- Read-only PTG stock filter; run before deploying ptg-inventory.
begin;
create or replace function public.ptg_positive_reference_barcodes(p_dealer_id uuid)
returns text[]
language sql stable security invoker set search_path = ''
as $$
  select case when exists (
    select 1 from public.ptg_location_quantity_reports r where r.dealer_id = p_dealer_id
  ) then array(
    select distinct q.barcode from public.ptg_location_quantities q
    where q.dealer_id = p_dealer_id and q.quantity > 0
    order by q.barcode
  ) else null::text[] end;
$$;
revoke all on function public.ptg_positive_reference_barcodes(uuid) from public, anon, authenticated;
grant execute on function public.ptg_positive_reference_barcodes(uuid) to service_role;
commit;
