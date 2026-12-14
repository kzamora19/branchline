-- Synthetic staging only. Requires the transaction lookup migration.
begin;
do $fixtures$
declare
  a public.profiles%rowtype;
  ps public.profiles%rowtype;
begin
  select * into strict a from public.profiles where active and role='admin';
  select * into strict ps from public.profiles where active and role='ps';
  perform set_config('qa.admin',a.id::text,true);
  perform set_config('qa.other',ps.branch_id::text,true);
  perform set_config('qa.ps',ps.id::text,true);
  perform set_config('qa.district',(select district_id::text from public.branches where id=ps.branch_id),true);
  perform set_config('request.jwt.claim.sub',a.id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  insert into public.payment_modes(dealer_id,name,position) values(a.dealer_id,'QA CASH',10);
  insert into public.products(dealer_id,branch_id,barcode,model_description,brand,srp)
    values(a.dealer_id,ps.branch_id,'99009631','QA EXISTING','QA',500);
end
$fixtures$;
set local role authenticated;
do $create$
declare
  b uuid;
  d uuid:=current_setting('qa.district')::uuid;
begin
  perform public.import_global_products((select dealer_id from public.profiles where id=auth.uid()),
    '[{"barcode":"99009632","description":"QA FUTURE PRODUCT","brand":"QA"}]');
  b:=public.create_branch(d,'QA FUTURE','QAFUT');
  perform set_config('qa.future',b::text,true);
  perform public.catalog_fill_standard_srp(b,'99009632','QA FUTURE PRODUCT',650);
  begin
    perform public.catalog_fill_standard_srp(b,'99009632','QA FUTURE PRODUCT',999);
    raise exception 'Existing SRP overwritten';
  exception when raise_exception then
    if sqlerrm<>'Shared product or SRP changed' then raise; end if;
  end;
  perform public.review_priced_promotion(b,'QA9632','QA FUTURE PROMO',current_date,current_date,false,
    'QA SOURCE',1,'QA SYNTHETIC PROMOTION','[{"id":"paid","barcode":"99009632","quantity":1,"free":false}]',650,590);
  if (select count(*) from public.reviewed_promotions where barcode='QA9632' and branch_id=b and tag_price=590)<>1
    or exists(select 1 from public.reviewed_promotions where barcode='QA9632' and branch_id<>b) then
    raise exception 'Promotion scope changed';
  end if;
  if exists(select 1 from public.products where branch_id=b) then raise exception 'Copied products'; end if;
  if not exists(select 1 from public.catalog_transaction_product(b,'99009632') where srp=650 and id is null) then
    raise exception 'Future branch cannot read shared price';
  end if;
end
$create$;
reset role;
update public.profiles set branch_id=current_setting('qa.future')::uuid where id=current_setting('qa.ps')::uuid;
select set_config('request.jwt.claim.sub',current_setting('qa.ps'),true);
set local role authenticated;
do $sale$
declare
  b uuid:=current_setting('qa.future')::uuid;
  request_id uuid:=gen_random_uuid();
  payload jsonb:=jsonb_build_object('p_customer_name','QA CUSTOMER','p_invoice_number','QA9632',
    'p_sold_on',current_date,'p_lines','[{"barcode":"99009632","selling_price":600,"quantity":1,"srp":650}]'::jsonb,
    'p_payment_mode','QA CASH','p_city','QA City','p_barangay','QA Barangay','p_serials','[]'::jsonb,
    'p_fulfillment_method','pickup');
begin
  if exists(select 1 from public.catalog_transaction_product(current_setting('qa.other')::uuid,'99009632')) then
    raise exception 'Cross branch lookup';
  end if;
  begin
    perform public.catalog_fill_standard_srp(b,'99009632','QA FUTURE PRODUCT',999);
    raise exception 'Nonadmin SRP write';
  exception when insufficient_privilege then null;
  end;
  perform public.branchline_save_sale_once(request_id,payload);
  perform public.branchline_save_sale_once(request_id,payload);
  if (select count(*) from public.sales where branch_id=b and invoice_number='QA9632')<>1 then
    raise exception 'Sale receipt replay failed';
  end if;
  if not exists(select 1 from public.sale_lines where branch_id=b and barcode='99009632'
      and model_description='QA FUTURE PRODUCT' and selling_price=600 and srp=650 and quantity=1) then
    raise exception 'Sale missing catalog snapshot';
  end if;
  if exists(select 1 from public.products where branch_id=b) then raise exception 'Sale created branch copies'; end if;
end
$sale$;
reset role;
do $protected$
declare
  b uuid:=current_setting('qa.future')::uuid;
  actor uuid:=current_setting('qa.admin')::uuid;
  snapshot uuid;
begin
  insert into public.inventory_snapshots(branch_id,imported_by,reported_at,files,products,quantity)
    values(b,actor,now(),'QA CUTBACK',1,1) returning id into snapshot;
  insert into public.inventory_stock(branch_id,barcode,quantity,serialized,snapshot_id)
    values(b,'99009632',1,true,snapshot);
  insert into public.inventory_serials(branch_id,barcode,serial,status)
    values(b,'99009632','QA-CUTBACK-SERIAL','available');
  insert into public.customer_master_records(branch_id,name,updated_by)
    values(b,'QA CUTBACK CUSTOMER',actor);
end
$protected$;
create temporary view qa_protected_data as
  select to_jsonb(u) as record from public.inventory_serials u
  union all select to_jsonb(s) from public.inventory_stock s
  union all select to_jsonb(c) from public.customer_master_records c;
create temporary table qa_before on commit drop as select * from qa_protected_data;
create temporary table qa_receipt_baseline on commit drop as
  select to_jsonb(s) as row from public.sales s where s.branch_id=current_setting('qa.future')::uuid;
create temporary table qa_line_baseline on commit drop as
  select to_jsonb(l) as row from public.sale_lines l where l.branch_id=current_setting('qa.future')::uuid;
\ir global-catalog-client-cutback.sql
\ir global-catalog-client-cutback.sql
set local role authenticated;
do $legacy_read$
declare
  b uuid:=current_setting('qa.future')::uuid;
begin
  if (select count(*) from public.products where branch_id=b and barcode='99009632'
    and model_description='QA FUTURE PRODUCT' and srp=650 and active)<>1 then
    raise exception 'Old client cannot read the shared product after cutback';
  end if;
end
$legacy_read$;
reset role;
do $preserve$
begin
  if exists(select * from qa_before except all select * from qa_protected_data)
    or exists(select * from qa_protected_data except all select * from qa_before) then
    raise exception 'Cutback changed customer, serial or inventory data';
  end if;
  if exists(select row from qa_receipt_baseline except all select to_jsonb(s) from public.sales s)
    or exists(select row from qa_line_baseline except all select to_jsonb(l) from public.sale_lines l) then
    raise exception 'Cutback modified sales or lines';
  end if;
end
$preserve$;
select set_config('request.jwt.claim.sub',current_setting('qa.admin'),true);
set local role authenticated;
do $legacy$
begin
  perform public.update_product('99009632','QA','QA EDIT','99009632','AUDIO','OTHER',700);
  perform public.import_unified_products(
    '[{"barcode":"99009632","description":"QA REVISED PRODUCT","brand":"QA","srp":750}]');
  if not exists(select 1 from public.global_products where barcode='99009632'
    and model_description='QA REVISED PRODUCT' and srp=750) then
    raise exception 'Legacy catalog was not synchronized';
  end if;
  if not exists(select 1 from public.sale_lines where branch_id=current_setting('qa.future')::uuid
    and barcode='99009632' and model_description='QA FUTURE PRODUCT' and srp=650 and selling_price=600
    and category is null and sub_category is null) then
    raise exception 'Historical sale changed after import';
  end if;
end
$legacy$;
rollback;
select 'Future branch sale, promotion, receipt replay, SRP and client cutback passed' as result;
