-- Keep branch records authoritative while legacy writers remain active.
-- Canonical-only products are visible in the same authorized branch context.
alter table public.global_products add column if not exists legacy_deleted_at timestamptz;

-- The legacy delete RPC logs its snapshot before deleting branch rows.
-- Keep the canonical row for reconciliation and suppress it from fallback reads.
create or replace function branchline_private.mark_global_catalog_legacy_delete()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  update public.global_products g
  set legacy_deleted_at=new.deleted_at
  where g.dealer_id=new.dealer_id
    and exists (
      select 1 from jsonb_array_elements(new.snapshot) x
      where lower(public.normalize_barcode(x->>'barcode'))=lower(g.barcode)
    );
  return new;
end
$$;
revoke all on function branchline_private.mark_global_catalog_legacy_delete() from public,anon,authenticated;
create or replace trigger global_catalog_mark_legacy_delete
after insert on public.product_deletions
for each row execute function branchline_private.mark_global_catalog_legacy_delete();

create or replace function public.global_catalog_for_branch(p_branch_id uuid)
returns table(legacy_product_id uuid,branch_id uuid,barcode text,model_description text,brand text,category text,sub_category text,srp numeric,active boolean)
language sql stable security invoker set search_path=pg_catalog,public as $$
 with authorized_branch as (
   select b.id,b.dealer_id
   from public.branches b
   where b.id=p_branch_id and (select auth.uid()) is not null
     and public.is_dealer_member(b.dealer_id) and public.can_access_branch(b.id)
 )
 select p.id,b.id,p.barcode,p.model_description,p.brand,p.category,p.sub_category,p.srp,p.active
 from authorized_branch b
 join public.products p on p.dealer_id=b.dealer_id and p.branch_id=b.id
 where p.active
 union all
 select null::uuid,b.id,g.barcode,g.model_description,g.brand,g.category,g.sub_category,g.srp,true
 from authorized_branch b
 join public.global_products g on g.dealer_id=b.dealer_id
 where g.legacy_deleted_at is null and not exists (
   select 1 from public.products p
   where p.dealer_id=b.dealer_id and p.branch_id=b.id and p.barcode=g.barcode
 )
$$;
revoke all on function public.global_catalog_for_branch(uuid) from public,anon,authenticated;
grant execute on function public.global_catalog_for_branch(uuid) to authenticated;
