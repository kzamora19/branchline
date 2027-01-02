-- Isolated Sales Tracker staging only. Synthetic records roll back.
begin;
set local statement_timeout='8s';
do $fixture$ begin
  perform set_config('request.jwt.claim.sub',(select id::text from public.profiles where role='admin' and active),true);
  perform set_config('request.jwt.claim.role','authenticated',true);
end $fixture$;
set local role authenticated;
do $load$
declare
  b uuid:=(select id from public.branches order by id limit 1);
  payload jsonb;
begin
  select jsonb_agg(jsonb_build_object('barcode',(98000000+n)::text,'description','QA '||n,
      'quantity',case when n<=821 then 1 else 0 end,'serials','[]'::jsonb))
    into payload from generate_series(1,8321) n;
  perform public.import_unified_inventory(b,now(),'QA 8321',payload);
  if (select count(*) from public.global_products where barcode between '98000001' and '98008321')<>8321
    or exists(select 1 from public.products where barcode between '98000001' and '98008321')
    or (select sum(quantity) from public.inventory_stock where branch_id=b) is distinct from 821::bigint
    then raise exception 'Failed load verification'; end if;
end $load$;
rollback;
select '8321 rows, 821 units, one shared product per barcode' as result;
