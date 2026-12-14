-- Reference prices may fill missing values only for authorized administrators.
create or replace function public.catalog_fill_standard_srp(
  p_branch uuid,p_code text,p_description text,p_srp numeric
) returns numeric language plpgsql security invoker set search_path=pg_catalog as $$
declare
  dealer uuid;
  price numeric;
begin
  select b.dealer_id into dealer from public.branches b
  where b.id=p_branch and auth.uid() is not null and public.can_access_branch(b.id)
    and public.is_dealer_admin(b.dealer_id);
  if dealer is null then raise exception 'Administrator required' using errcode='42501'; end if;
  if p_srp is null or p_srp<=0 or p_srp>9999999999.99 or round(p_srp,2)<>p_srp then
    raise exception 'Invalid standard price';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog:'||dealer::text,0));
  if exists(select 1 from public.products p where p.dealer_id=dealer and p.barcode=p_code
    and (p.branch_id=p_branch or (p.active and (p.model_description is distinct from p_description
      or (p.srp>0 and p.srp<>p_srp))))) then raise exception 'Review branch identity and SRP'; end if;
  update public.global_products g set srp=p_srp,updated_at=now()
  where g.dealer_id=dealer and g.barcode=p_code and g.model_description=p_description
    and g.legacy_deleted_at is null and (coalesce(g.srp,0)=0 or g.srp=p_srp)
  returning g.srp into price;
  if not found then raise exception 'Shared product or SRP changed'; end if;
  return price;
end
$$;
revoke all on function public.catalog_fill_standard_srp(uuid,text,text,numeric) from public,anon;
grant execute on function public.catalog_fill_standard_srp(uuid,text,text,numeric) to authenticated;
