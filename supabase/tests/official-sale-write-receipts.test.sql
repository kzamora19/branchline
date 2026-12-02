\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database() <> 'central_test' then raise exception 'Disposable fixture required';end if;
 if has_table_privilege('authenticated','branchline_private.sale_write_receipts','select') or has_function_privilege('anon','public.branchline_save_sale_once(uuid,jsonb,timestamptz)','execute') then
  raise exception 'Receipt permissions unsafe';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $qa$
declare a uuid; b uuid; blocked boolean:=false; d date:=(now() at time zone 'Asia/Manila')::date;
 q jsonb:=jsonb_build_object('p_customer_name','Synthetic Receipt Customer','p_invoice_number','QA-RECEIPT-1','p_sold_on',d,'p_lines','[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,'p_payment_mode','CASH','p_city','Synthetic City','p_barangay','Synthetic Barangay','p_serials','[]'::jsonb,'p_fulfillment_method','pickup');
begin
 a:=public.branchline_save_sale_once('00000000-0000-0000-0000-000000000071',q);
 b:=public.branchline_save_sale_once('00000000-0000-0000-0000-000000000071',q);
 if a is null or a is distinct from b then raise exception 'Lost-response retry changed receipt';end if;
 begin perform public.branchline_save_sale_once('00000000-0000-0000-0000-000000000071',jsonb_set(q,'{p_customer_name}','"Different customer"'));exception when SQLSTATE '22023' then blocked:=true;end;
 if not blocked then raise exception 'Changed retry accepted';end if;
 blocked:=false;
 begin perform public.branchline_save_sale_once('00000000-0000-0000-0000-000000000072',q);exception when unique_violation then blocked:=true;end;
 if not blocked then raise exception 'Second request ID duplicated invoice';end if;
 blocked:=false;
 begin perform public.branchline_save_sale_once('00000000-0000-0000-0000-000000000073',jsonb_set(jsonb_set(q,'{p_invoice_number}','"QA-ROLLBACK"'),'{p_lines}','[]'));exception when others then blocked:=true;end;
 if not blocked then raise exception 'Invalid sale accepted';end if;
end $qa$;
reset role;
do $$ begin
 if (select count(*) from public.sales where invoice_number='QA-RECEIPT-1')<>1 then raise exception 'Duplicate sale';end if;
 if (select quantity from public.inventory_stock where barcode='00000529' and branch_id='00000000-0000-0000-0000-000000000011')<>0 then raise exception 'Stock was not deducted exactly once';end if;
 if (select count(*) from branchline_private.sale_write_receipts)<>1 then raise exception 'Rollback left a receipt';end if;
 if exists(select 1 from public.sales where invoice_number='QA-ROLLBACK') then raise exception 'Failed write left sale';end if;
end $$;
rollback;
select 'PASS: regular-sale replay, payload conflict, duplicate invoice, atomic stock change and rollback' as evidence;
