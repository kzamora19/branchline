-- Phase 2 candidate: one canonical import with temporary compatibility
-- records for legacy transaction writers. Both writes are atomic.
-- Do not activate independently of the existing legacy-writer audit.
create function public.import_global_catalog_compatible(p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare v_dealer uuid; v_canonical jsonb; v_global jsonb; v_legacy jsonb;
begin
 select dealer_id into v_dealer from public.profiles where id=auth.uid() and active and role='admin';
 if v_dealer is null or not public.is_dealer_admin(v_dealer) then raise exception 'Administrator required' using errcode='42501';end if;
 v_global:=public.import_global_products(v_dealer,p_items);
 select jsonb_agg(jsonb_build_object('barcode',g.barcode,'description',g.model_description,'brand',coalesce(g.brand,''),'category',g.category,'sub_category',g.sub_category,'srp',g.srp) order by g.barcode)
 into v_canonical from public.global_products g
 join jsonb_to_recordset(p_items) x(barcode text) on g.barcode=public.normalize_barcode(x.barcode)
 where g.dealer_id=v_dealer;
 if jsonb_array_length(v_canonical) is distinct from jsonb_array_length(p_items) then raise exception 'Canonical import verification failed';end if;
 v_legacy:=public.import_unified_products(v_canonical);
 if (v_legacy->>'products')::integer is distinct from jsonb_array_length(p_items) then raise exception 'Legacy projection verification failed';end if;
 -- Check every compatibility record, not just a receipt or a row count.
 if exists (
  select 1 from public.branches b cross join jsonb_to_recordset(v_canonical) x(barcode text,description text,brand text,category text,sub_category text,srp numeric)
  left join public.products p on p.branch_id=b.id and p.dealer_id=b.dealer_id and p.barcode=x.barcode
  where b.dealer_id=v_dealer and (p.id is null or not p.active or
   (p.model_description,coalesce(nullif(btrim(p.brand),''),''),nullif(btrim(p.category),''),nullif(btrim(p.sub_category),''),p.srp)
   is distinct from (x.description,coalesce(nullif(btrim(x.brand),''),''),nullif(btrim(x.category),''),nullif(btrim(x.sub_category),''),x.srp))
 ) then raise exception 'Legacy projection disagrees with shared catalog; batch rolled back';end if;
 return jsonb_build_object('products',(v_global->>'products')::integer,'scope','global_catalog','compatibility_rows',(v_legacy->>'rows_written')::integer);
end $$;
revoke all on function public.import_global_catalog_compatible(jsonb) from public,anon,authenticated;
grant execute on function public.import_global_catalog_compatible(jsonb) to authenticated;
