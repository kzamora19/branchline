-- Apply after the branch reader. Only audited procedure bodies are patched.
-- Use the original products row type for transaction writers and their snapshots.
create or replace function public.catalog_transaction_product(p_branch_id uuid, p_code text)
returns setof public.products language sql stable security invoker
set search_path=pg_catalog,public as $$
  select p.*
  from public.products p
  where p.branch_id=p_branch_id and p.barcode=p_code and p.active
    and auth.uid() is not null and public.can_access_branch(p_branch_id)
    and public.is_dealer_member(p.dealer_id)
  union all
  select null::uuid,g.dealer_id,b.id,g.barcode,g.model_description,
         coalesce(g.brand,''),true,g.created_at,g.updated_at,g.category,g.sub_category,g.srp
  from public.branches b join public.global_products g on g.dealer_id=b.dealer_id
  where b.id=p_branch_id and g.barcode=p_code and g.legacy_deleted_at is null
    and auth.uid() is not null and public.can_access_branch(b.id)
    and public.is_dealer_member(b.dealer_id)
    and not exists (select 1 from public.products p where p.branch_id=b.id and p.barcode=p_code)
$$;
revoke all on function public.catalog_transaction_product(uuid,text) from public,anon;
grant execute on function public.catalog_transaction_product(uuid,text) to authenticated;

-- Preserve all original authorization, price, stock and receipt checks.
do $patch$
declare
  item record;
  original text;
  revised text;
begin
  for item in select * from (values
    ('public','save_ps_sale','bc2f6e8f7bf675343c76742462467876','v_branch_id,v_barcode'),
    ('public','review_promotion','2f27150b938bca8e620c5edb2c29e46a','p_branch,v_code'),
    ('public','review_priced_promotion','9d5eedee665c0e8891fceeffb98d5af6','p_branch,v_code'),
    ('public','central_promotion_review_match','81202bce52fc570996202c8d27c77a27','p_branch,v_barcode'),
    ('branchline_private','save_promotion_sales','9d3fe0a63fc94f663205b4f32eb1309f','v_promo.branch_id,v_component->>''barcode'''),
    ('public','create_branch','4828815660d6ba71548ffc995d0596aa',null),
    ('public','create_branch','a5e97fb00f23b9cbbadef2c37a9a6605',null)
  ) as t(schema_name,routine,body_hash,lookup_args)
  loop
    select pg_get_functiondef(p.oid) into strict original
    from pg_proc p join pg_namespace n on p.pronamespace=n.oid
    where n.nspname=item.schema_name and p.proname=item.routine and md5(p.prosrc)=item.body_hash;
    if item.lookup_args is null then
      revised:=regexp_replace(original,'insert into public[.]products[^;]+;', '');
    else
      revised:=replace(original,'from public.products',
        'from public.catalog_transaction_product('||item.lookup_args||')');
    end if;
    if revised=original then raise exception 'Unrecognized catalog lookup in %',item.routine; end if;
    execute revised;
  end loop;
end
$patch$;
