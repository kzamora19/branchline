-- Synthetic fixtures only. Run on disposable PostgreSQL, never on production.
begin;
insert into public.reviewed_promotions(id,dealer_id,branch_id,barcode,description,valid_from,valid_to,price_conflict,source_name,source_page,source_excerpt,components,reviewed_by,memo_srp,tag_price)
values
 ('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','90001','Single item promotion',current_date-30,current_date+30,false,'fixture.pdf',1,'Single item','[{"id":"paid","barcode":"00000529","quantity":1,"free":false}]','00000000-0000-0000-0000-000000000021',59.95,49.95),
 ('00000000-0000-0000-0000-000000000082','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','90002','Paid and free same barcode',current_date-30,current_date+30,false,'fixture.pdf',1,'Bundle','[{"id":"paid","barcode":"00000529","quantity":3,"free":false},{"id":"free","barcode":"00000529","quantity":1,"free":true}]','00000000-0000-0000-0000-000000000021',239.80,99.95),
 ('00000000-0000-0000-0000-000000000083','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','90003','Serialized product and free item',current_date-30,current_date+30,false,'fixture.pdf',1,'Bundle','[{"id":"paid","barcode":"00000528","quantity":1,"free":false},{"id":"free","barcode":"00000529","quantity":1,"free":true}]','00000000-0000-0000-0000-000000000021',309.90,249.95);
update public.inventory_stock set quantity=0 where barcode='00000529';
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',true);
set local role authenticated;
do $test$
declare single jsonb := '[{"promotion":"00000000-0000-0000-0000-000000000081","bundle_total":249.75,"bundle_quantity":5,"acknowledge_warnings":false}]';
  paid_free jsonb := '[{"promotion":"00000000-0000-0000-0000-000000000082","bundle_total":199.90,"bundle_quantity":2,"acknowledge_warnings":false,"late_sale_barcodes":["00000529"]}]';
  mixed jsonb := '[{"promotion":"00000000-0000-0000-0000-000000000083","bundle_total":499.90,"bundle_quantity":2,"acknowledge_warnings":false,"late_sale_barcodes":["00000529"]}]';
  serials jsonb := '[{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-A"},{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-B"}]';
begin
  begin
    perform public.save_promotion_sales(single,'Fixture','QA-PROMO-BLOCK',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
    raise exception 'Normal zero-stock promotion unexpectedly accepted';
  exception when raise_exception then if sqlerrm not like 'Insufficient available quantity%' then raise; end if; end;
  begin
    perform public.save_promotion_sales(jsonb_set(single,'{0,bundle_quantity}','0'),'Fixture','QA-INVALID-QTY',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
    raise exception 'Zero bundle quantity accepted';
  exception when raise_exception then if sqlerrm not like 'Bundle quantity%' then raise; end if; end;
  begin
    perform public.save_promotion_sales(jsonb_set(single,'{0,late_sale_barcodes}','["00000528"]'),'Fixture','QA-WRONG-BARCODE',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
    raise exception 'Unrelated late-sale barcode accepted';
  exception when raise_exception then if sqlerrm not like 'Every late-sale confirmation%' then raise; end if; end;
  perform public.save_promotion_sales(jsonb_set(single,'{0,late_sale_barcodes}','["00000529"]'),'Fixture','QA-PROMO-FIVE',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
  perform public.save_promotion_sales(paid_free,'Fixture','QA-PROMO-FREE',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
  begin
    perform public.save_promotion_sales(mixed,'Fixture','QA-SERIAL-BLOCK',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
    raise exception 'Missing serialized units accepted';
  exception when raise_exception then if sqlerrm not like 'Choose one available serial%' then raise; end if; end;
  perform public.save_promotion_sales(mixed,'Fixture','QA-PROMO-MIXED',current_date,'[]','CASH','City','Barangay',serials,'pickup',null);
end $test$;
reset role;
do $test$
declare a uuid; b uuid; c uuid;
begin
  select id into strict a from public.sales where invoice_number='QA-PROMO-FIVE';
  select id into strict b from public.sales where invoice_number='QA-PROMO-FREE';
  select id into strict c from public.sales where invoice_number='QA-PROMO-MIXED';
  if (select sum(quantity) from public.sale_lines where sale_id=a) is distinct from 5
    or (select sum(quantity*selling_price) from public.sale_lines where sale_id=a) is distinct from 249.75
    or not exists(select 1 from public.sale_promotion_groups where sale_id=a and source_snapshot->>'bundle_quantity'='5' and bundle_total=249.75)
    or not exists(select 1 from public.sale_stock_entry_exceptions where sale_id=a and barcode='00000529' and quantity=5) then
    raise exception 'Five-unit promotion did not preserve quantity, price, and audit.';
  end if;
  if (select sum(quantity) from public.sale_lines where sale_id=b) is distinct from 8
    or (select sum(l.quantity) from public.sale_lines l join public.sale_promotion_lines p on p.line_id=l.id where l.sale_id=b and p.free) is distinct from 2
    or (select sum(quantity*selling_price) from public.sale_lines where sale_id=b) is distinct from 199.90
    or not exists(select 1 from public.sale_stock_entry_exceptions where sale_id=b and barcode='00000529' and quantity=8) then
    raise exception 'Paid and free items or split-cent audit did not scale together.';
  end if;
  if not exists(select 1 from public.sale_stock_entry_exceptions where sale_id=c and barcode='00000529' and quantity=2)
    or (select count(*) from public.sale_serials where sale_id=c and barcode='00000528')<>2
    or (select quantity from public.inventory_stock where barcode='00000528') is distinct from 0
    or (select quantity from public.inventory_stock where barcode='00000529') is distinct from 0
    or exists(select 1 from public.inventory_sale_allocations where sale_id in (a,b,c) and barcode='00000529') then
    raise exception 'Late-sale stock or ordinary serialized stock changed incorrectly.';
  end if;
end $test$;
rollback;
