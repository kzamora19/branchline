-- Synthetic PostgreSQL verification; never run against production.
begin;
insert into public.products(dealer_id,branch_id,barcode,active,srp) values
 ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','00000530',true,59.95);
insert into public.reviewed_promotions(id,dealer_id,branch_id,barcode,description,valid_from,valid_to,price_conflict,source_name,source_page,source_excerpt,components,reviewed_by,memo_srp,tag_price)
values ('00000000-0000-0000-0000-000000000081','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000011','90001','Single item',current_date-30,current_date+30,false,'fixture.pdf',1,'Single item','[{"id":"paid","barcode":"00000529","quantity":1,"free":false}]','00000000-0000-0000-0000-000000000021',59.95,49.95);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',true);
set local role authenticated;
do $test$
declare partial jsonb := '[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":3}]';
  zero_line jsonb := jsonb_set(partial,'{0,quantity}','1');
  missing_line jsonb := jsonb_set(zero_line,'{0,barcode}','"00000530"');
  serial_line jsonb := '[{"barcode":"00000528","srp":249.95,"selling_price":200,"quantity":3}]';
  serials jsonb := '[{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-A"},{"barcode":"00000528","serial":"SYNTHETIC-SERIAL-B"},{"barcode":"00000528","serial":"MISSING-LATE-SERIAL","manual":true}]';
  v_id uuid;
begin
  v_id:=public.save_sale_with_delivery('Fixture','QA-PARTIAL',current_date,partial,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
  perform public.save_sale_with_delivery('Fixture edited','QA-PARTIAL',current_date,jsonb_set(partial,'{0,selling_price}','50'),p_sale_id=>v_id,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
  perform public.save_sale_with_delivery('Fixture','QA-ZERO',current_date,zero_line,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
  perform public.save_sale_with_delivery('Fixture','QA-MISSING',current_date,missing_line,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
  perform public.save_promotion_sales('[{"promotion":"00000000-0000-0000-0000-000000000081","bundle_total":49.95,"acknowledge_warnings":false}]','Fixture','QA-BUNDLE-SHORT',current_date,'[]','CASH','City','Barangay','[]','pickup',null);
  begin
    perform public.save_sale_with_delivery('Fixture','QA-ZERO',current_date,zero_line,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
    raise exception 'Duplicate invoice accepted';
  exception when unique_violation then null; end;
  begin
    perform public.save_sale_with_delivery('Fixture','QA-NO-SERIAL',current_date,serial_line,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
    raise exception 'Serialized sale accepted without real serials';
  exception when raise_exception then if sqlerrm not like 'Choose one available serial%' then raise; end if; end;
  perform public.save_sale_with_delivery('Fixture','QA-MANUAL-SERIAL',current_date,serial_line,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_serials=>serials,p_fulfillment_method=>'pickup');
  begin
    perform public.save_sale_with_delivery('Fixture','QA-DUPLICATE-SERIAL',current_date,jsonb_set(serial_line,'{0,quantity}','1'),p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_serials=>'[{"barcode":"00000528","serial":"MISSING-LATE-SERIAL","manual":true}]',p_fulfillment_method=>'pickup');
    raise exception 'Duplicate serial accepted';
  exception when raise_exception then if sqlerrm not like 'Serial % is not available%' then raise; end if; end;
  begin
    perform public.save_sale_with_delivery('Fixture','QA-UNKNOWN',current_date,jsonb_set(zero_line,'{0,barcode}','"00009999"'),p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
    raise exception 'Unknown catalog barcode accepted';
  exception when raise_exception then if sqlerrm not like 'Barcode % is not active%' then raise; end if; end;
end $test$;
reset role;
do $test$
declare v_id uuid;
begin
  select s.id into strict v_id from public.sales s where invoice_number='QA-PARTIAL';
  if not exists(select 1 from public.sale_stock_entry_exceptions e where e.sale_id=v_id and e.quantity=3 and e.allocated_quantity=2 and e.available_at_entry=2) then raise exception 'Partial shortage audit missing'; end if;
  if not exists(select 1 from public.inventory_sale_allocations a where a.sale_id=v_id and a.quantity=2 and a.base_quantity=0) then raise exception 'Partial stock allocation incorrect'; end if;
  if (select sum(quantity*selling_price) from public.sale_lines where sale_id=v_id)<>150 then raise exception 'Sale totals were changed by allocation'; end if;
  if (select quantity from public.inventory_stock where barcode='00000529')<>0 then raise exception 'Non-serialized stock incorrectly deducted'; end if;
  if (select count(*) from public.sale_stock_entry_exceptions e join public.sales s on s.id=e.sale_id where s.invoice_number in ('QA-ZERO','QA-MISSING','QA-BUNDLE-SHORT') and e.allocated_quantity=0 and e.quantity=1)<>3 then raise exception 'Zero, missing, or bundle audit missing'; end if;
  if exists(select 1 from public.inventory_stock where barcode='00000530') then raise exception 'Missing inventory row was fabricated'; end if;
  if not exists(select 1 from public.manual_sale_serial_entries where serial='MISSING-LATE-SERIAL' and sale_id is not null) then raise exception 'Manual serial audit missing'; end if;
  if (select quantity from public.inventory_stock where barcode='00000528')<>0 then raise exception 'Serialized stock deducted incorrectly'; end if;
  if has_table_privilege('authenticated','public.sale_stock_entry_exceptions','INSERT') then raise exception 'Audit table allows direct writes'; end if;
end $test$;
-- Model the existing replacement-snapshot baseline update: the new imported
-- balance is authoritative, with no retroactive debit for the unallocated units.
update public.inventory_stock set quantity=5 where barcode='00000529';
update public.inventory_sale_allocations set base_quantity=quantity,base_serials=serials where barcode='00000529';
set local role authenticated;
do $test$
declare v_id uuid;
begin
  select s.id into strict v_id from public.sales s where invoice_number='QA-PARTIAL';
  perform public.save_sale_with_delivery('Fixture corrected','QA-PARTIAL',current_date,'[{"barcode":"00000529","srp":59.95,"selling_price":51,"quantity":3}]',p_sale_id=>v_id,p_payment_mode=>'CASH',p_city=>'City',p_barangay=>'Barangay',p_fulfillment_method=>'pickup');
end $test$;
reset role;
do $test$
begin
  if (select quantity from public.inventory_stock where barcode='00000529')<>5 then raise exception 'Replacement snapshot was double-deducted'; end if;
end $test$;
rollback;
