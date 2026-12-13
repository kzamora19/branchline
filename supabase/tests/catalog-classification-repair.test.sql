-- Run after the reviewed maintenance migration on disposable PostgreSQL only.
begin;
do $test$
declare
  d uuid:='00000000-0000-0000-0000-000000000001';
  e jsonb:='[
    {"barcode":"00065652","brand":"TCL","category":"TV","sub_category":"SMART","master_rows":1,"memo_rows":5},
    {"barcode":"00000002","brand":"TCL","category":"TV","sub_category":"SMART","master_rows":1,"memo_rows":1},
    {"barcode":"00000003","brand":"TCL","category":"TV","master_rows":1,"memo_rows":1},
    {"barcode":"00000004","brand":"TCL","category":"TV","master_rows":1,"memo_rows":1},
    {"barcode":"00000004","brand":"LG","category":"TV","master_rows":1,"memo_rows":1},
    {"barcode":"00000005","brand":"TCL","category":"TV","master_rows":1,"memo_rows":1},
    {"barcode":"00000006","brand":"TCL","category":"TV","master_rows":1,"memo_rows":1}]';
  plan jsonb; digest text; n integer; result jsonb;
  stock_before jsonb; serials_before jsonb; history_before jsonb;
begin
  select jsonb_agg(to_jsonb(p) order by p.barcode,p.product_id),count(*)::int into plan,n
    from branchline_private.catalog_classification_plan(d,e) p;
  if n<>2 or exists(select 1 from jsonb_array_elements(plan) p where p->>'barcode'<>'00065652') then
    raise exception 'Unexpected classification plan: %',plan;
  end if;
  digest:=encode(sha256(convert_to(plan::text,'UTF8')),'hex');
  select jsonb_agg(to_jsonb(s) order by s.branch_id,s.barcode) into stock_before from inventory_stock s;
  select jsonb_agg(to_jsonb(s) order by s.branch_id,s.barcode,s.serial) into serials_before from inventory_serials s;
  select jsonb_agg(to_jsonb(l) order by id) into history_before from sale_lines l;
  begin
    perform branchline_private.apply_catalog_classification_repair(d,e,n,repeat('0',64));
    raise exception 'Unreviewed plan accepted';
  exception when raise_exception then
    if sqlerrm not like 'Catalog or evidence changed%' then raise;end if;
  end;
  result:=branchline_private.apply_catalog_classification_repair(d,e,n,digest);
  if result->>'corrected_records'<>'2' then raise exception 'Wrong result: %',result;end if;
  if (select count(*) from products where dealer_id=d and barcode='00065652' and brand='TCL' and category='TV' and sub_category='SMART')<>2 then
    raise exception 'Expected both branch products to be classified';end if;
  if not exists(select 1 from products where dealer_id<>d and barcode='00065652' and brand='Unclassified') then raise exception 'Cross-dealer mutation';end if;
  if history_before is distinct from (select jsonb_agg(to_jsonb(l) order by id) from sale_lines l) then raise exception 'Historical sale line changed';end if;
  if exists(select 1 from branchline_private.catalog_preservation_scope) then raise exception 'Catalog preservation marker leaked';end if;
  if stock_before is distinct from (select jsonb_agg(to_jsonb(s) order by s.branch_id,s.barcode) from inventory_stock s)
    or serials_before is distinct from (select jsonb_agg(to_jsonb(s) order by s.branch_id,s.barcode,s.serial) from inventory_serials s)
    or history_before is distinct from (select jsonb_agg(to_jsonb(l) order by id) from sale_lines l)
    or exists(select 1 from products where dealer_id=d and srp<>1000) then raise exception 'Stock, serial or recorded price/quantity changed';end if;
  if (select count(*) from branchline_private.catalog_classification_repairs where batch_id=(result->>'batch_id')::uuid)<>2 then raise exception 'Missing audit';end if;
  if exists(select 1 from branchline_private.catalog_classification_plan(d,e)) then raise exception 'Replay is not empty';end if;
  if has_function_privilege('authenticated','branchline_private.apply_catalog_classification_repair(uuid,jsonb,integer,text)','EXECUTE') then raise exception 'Maintenance RPC exposed';end if;
end $test$;
set local role authenticated;
select set_config('branchline.catalog_metadata_repair','on',true);
select set_config('branchline.preserve_catalog_dependents','on',true);
do $test$
begin
  begin
    update products set brand='OVERRIDE' where barcode='00000004';
    raise exception 'Non-admin bypassed classification gate';
  exception when raise_exception then
    if sqlerrm not like 'Only an administrator%' then raise;end if;
  end;
end $test$;
reset role;
rollback;
