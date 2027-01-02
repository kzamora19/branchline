-- Synthetic Sales Tracker staging fixtures. No persistent records.
begin;
set local statement_timeout='8s';
do $fixture$ begin
  perform set_config('request.jwt.claim.sub',(select id::text from public.profiles where role='admin' and active),true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('qa.manager',(select id::text from public.profiles where role='manager' and active),true);
end $fixture$;
set local role authenticated;
do $receipt$
declare
  plan jsonb;
  payload jsonb:='{"p_items":[{"barcode":"99905342","description":"QA RECEIPT","brand":"LG","srp":1300}]}';
  evidence jsonb:='[{"barcode":"99905342","category":"AUDIO","sub_category":"SPEAKER","evidence":"QA MEMO"}]';
  result jsonb;
  batch jsonb;
begin
  plan:=public.branchline_begin_import_plan(repeat('d',64),1,false);
  result:=public.branchline_import_plan_step((plan->>'id')::uuid,0,'import_unified_products',payload);
  if result is distinct from public.branchline_import_plan_step((plan->>'id')::uuid,0,'import_unified_products',payload)
     or (result->>'products')::int is distinct from 1 then raise exception 'Receipt replay failed'; end if;
  if (public.branchline_classification_review(evidence,false)->>'rows')::int is distinct from 1 then
    raise exception 'Preview mismatch';
  end if;
  if exists(select 1 from public.global_products where barcode='99905342' and category is not null) then
    raise exception 'Preview modified product';
  end if;
  perform public.branchline_fill_missing_classifications(evidence);
  perform public.branchline_fill_missing_classifications('[{"barcode":"99905342","category":"OTHER","evidence":"QA CONFLICT"}]');
  if not exists(select 1 from public.global_products where barcode='99905342' and category='AUDIO' and sub_category='SPEAKER' and srp=1300)
    then raise exception 'Evidence failed or overwrote current classification'; end if;
  select jsonb_agg(jsonb_build_object('barcode',(97000000+n)::text,'description','QA '||n)) into batch from generate_series(1,1000) n;
  perform public.import_unified_products(batch);
  perform public.import_unified_products(batch);
  if (select count(*) from public.global_products where barcode between '97000001' and '97001000')<>1000
    or exists(select 1 from public.products where barcode between '97000001' and '97001000') then
    raise exception 'Bulk replay created incorrect records';
  end if;
  perform set_config('request.jwt.claim.sub',current_setting('qa.manager'),true);
  begin
    perform public.update_product('97000001','LG','QA','97000001','AUDIO',null,100);
    raise exception 'Manager filled missing price';
  exception when raise_exception then
    if sqlerrm<>'Administrator required for missing SRP' then raise; end if;
  end;
end
$receipt$;
rollback;
select 'Receipt replay, preview, classification, 1000-product replay and manager restriction passed' as result;
