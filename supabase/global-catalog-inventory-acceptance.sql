-- Isolated staging only. All fixtures, receipts and transfer events roll back.
begin;
do $setup$
declare
  a public.profiles%rowtype;
  m public.profiles%rowtype;
  source_id uuid;
  destination_id uuid;
begin
  select * into strict a from public.profiles where active and role='admin';
  select * into strict m from public.profiles where active and role='manager';
  perform set_config('request.jwt.claim.sub',a.id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('qa.manager',m.id::text,true);
  perform set_config('qa.admin',a.id::text,true);
  perform set_config('qa.ps',(select id::text from public.profiles where active and role='ps'),true);
  insert into public.payment_modes(dealer_id,name,position) values(a.dealer_id,'QA CASH',10);
  source_id:=public.create_branch(m.district_id,'QA INV SOURCE','QAIS');
  destination_id:=public.create_branch(m.district_id,'QA INV DEST','QAID');
  perform set_config('qa.source',source_id::text,true);
  perform set_config('qa.destination',destination_id::text,true);
  update public.profiles set branch_id=source_id where id=current_setting('qa.ps')::uuid;
  insert into public.manager_branches(dealer_id,manager_id,district_id,branch_id)
    select a.dealer_id,m.id,b.district_id,b.id from public.branches b
    where b.id in (source_id,destination_id) on conflict do nothing;
end
$setup$;
set local role authenticated;
do $inventory$
declare
  src uuid:=current_setting('qa.source')::uuid;
  payload jsonb;
  receipt jsonb;
  rows jsonb:='[{"barcode":"99907613","description":"QA INVENTORY ONLY","quantity":3,"serials":[]},{"barcode":"99907611","description":"REPORT NAME","quantity":2,"serials":[]},
    {"barcode":"99907612","description":"REPORT SERIAL","quantity":1,"serialized":true,
      "serials":[{"serial":"QA-TRANSFER-7612","received_on":"2026-01-01"}]}]';
begin
  perform public.import_global_products((select dealer_id from public.profiles where id=auth.uid()),
    '[{"barcode":"99907611","description":"QA SHARED","brand":"LG","srp":650},
      {"barcode":"99907612","description":"QA SERIAL","brand":"LG","srp":950}]');
  perform public.import_inventory(src,now()-interval '2 hours','QA legacy',rows);
  payload:=jsonb_build_object('p_branch',src,'p_reported_at',now()-interval '1 hour',
    'p_files','QA unified','p_items',rows);
  receipt:=to_jsonb(public.branchline_import_inventory_once('import_unified_inventory',payload));
  if receipt is null or to_jsonb(public.branchline_import_inventory_once('import_unified_inventory',payload))
    is distinct from receipt then raise exception 'Inventory receipt replay failed'; end if;
  if not exists(select 1 from public.global_products where barcode='99907613'
    and model_description='QA INVENTORY ONLY' and srp is null and brand is null)
    or exists(select 1 from public.products where barcode='99907613') then
    raise exception 'New product was not stored once with blank metadata';
  end if;
  if not exists(select 1 from public.inventory_catalog() where branch_id=src and barcode='99907611'
    and model_description='QA SHARED' and not missing_srp) then raise exception 'Inventory lost metadata'; end if;
  if exists(select 1 from public.products where barcode in ('99907611','99907612')) then
    raise exception 'Stock import recreated shared products';
  end if;
end
$inventory$;
select set_config('request.jwt.claim.sub',current_setting('qa.ps'),true);
do $sale$
declare
  src uuid:=current_setting('qa.source')::uuid;
  invoice uuid;
  item uuid;
  request_id uuid:=gen_random_uuid();
  returned uuid;
  lines jsonb;
begin
  if exists(select 1 from public.inventory_catalog() where branch_id=current_setting('qa.destination')::uuid)
    then raise exception 'Unauthorized inventory visible'; end if;
  perform public.branchline_save_sale_once(gen_random_uuid(),jsonb_build_object(
    'p_customer_name','QA RETURN','p_invoice_number','QA7611','p_sold_on',current_date,
    'p_lines','[{"barcode":"99907611","selling_price":600,"quantity":1,"srp":650}]'::jsonb,
    'p_payment_mode','QA CASH','p_city','QA City','p_barangay','QA Barangay',
    'p_serials','[]'::jsonb,'p_fulfillment_method','pickup'));
  select id into strict invoice from public.sales where branch_id=src and invoice_number='QA7611';
  select id into strict item from public.sale_lines where sale_id=invoice;
  lines:=jsonb_build_array(jsonb_build_object('line_id',item,'quantity',1,'serials','[]'::jsonb));
  returned:=public.process_sales_return(invoice,current_date,lines,'QA return',request_id);
  if public.process_sales_return(invoice,current_date,lines,'QA return',request_id) is distinct from returned
    then raise exception 'Duplicate return'; end if;
  if not exists(select 1 from public.sale_lines where sale_id=returned and quantity=-1 and srp=650
    and selling_price=600 and model_description='QA SHARED') then raise exception 'Incorrect return snapshot'; end if;
end
$sale$;
select set_config('request.jwt.claim.sub',current_setting('qa.manager'),true);
do $transfer$
declare
  src uuid:=current_setting('qa.source')::uuid;
  dest uuid:=current_setting('qa.destination')::uuid;
  batch_id uuid;
begin
  batch_id:=public.submit_inventory_transfer(src,dest,
    '[{"barcode":"99907613","quantity":2,"serials":[]}]','QA cancellation');
  perform public.review_inventory_transfer(batch_id,'reject_source');
  batch_id:=public.submit_inventory_transfer(src,dest,
    '[{"barcode":"99907612","quantity":1,"serials":[{"serial":"QA-TRANSFER-7612"}]}]','QA transfer');
  perform public.review_inventory_transfer(batch_id,'approve');
  perform public.review_inventory_transfer(batch_id,'receive');
end
$transfer$;
reset role;
do $verify$
declare
  src uuid:=current_setting('qa.source')::uuid;
  dest uuid:=current_setting('qa.destination')::uuid;
begin
  if (select quantity from public.inventory_stock where branch_id=src and barcode='99907613') is distinct from 3
    or (select quantity from public.inventory_stock where branch_id=src and barcode='99907611') is distinct from 2
    or (select quantity from public.inventory_stock where branch_id=src and barcode='99907612') is distinct from 0
    or (select quantity from public.inventory_stock where branch_id=dest and barcode='99907612') is distinct from 1
    then raise exception 'Unexpected stock balance'; end if;
  if not exists(select 1 from public.inventory_serials where branch_id=dest and serial='QA-TRANSFER-7612' and status='available')
    or exists(select 1 from public.inventory_serials where branch_id=src and serial='QA-TRANSFER-7612' and status<>'absent')
    then raise exception 'Incorrect serial ownership'; end if;
  if exists(select 1 from public.products where barcode in ('99907611','99907612')) then
    raise exception 'Return or transfer duplicated a shared product';
  end if;
end
$verify$;
rollback;
select 'Inventory, sale, return replay, serialized transfer and branch access passed' as result;
