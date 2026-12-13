-- Read shared product data in an authorized branch context without requiring
-- a branch product record. Nullable legacy_product_id is a compatibility
-- reference only, never a substitute for the stock or sale validation.
create function public.global_catalog_for_branch(p_branch_id uuid)
returns table(legacy_product_id uuid,branch_id uuid,barcode text,model_description text,brand text,category text,sub_category text,srp numeric,active boolean)
language sql stable security invoker set search_path=pg_catalog,public as $$
 select p.id,b.id,g.barcode,g.model_description,g.brand,g.category,g.sub_category,g.srp,true
 from public.branches b
 join public.global_products g on g.dealer_id=b.dealer_id
 left join public.products p on p.dealer_id=b.dealer_id and p.branch_id=b.id and p.barcode=g.barcode and p.active
 where b.id=p_branch_id and (select auth.uid()) is not null
 and public.is_dealer_member(b.dealer_id) and public.can_access_branch(b.id)
$$;
revoke all on function public.global_catalog_for_branch(uuid) from public,anon,authenticated;
grant execute on function public.global_catalog_for_branch(uuid) to authenticated;
