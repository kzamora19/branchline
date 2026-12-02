-- Only synthetic fixture data. Refuse any other database.
\set ON_ERROR_STOP on
do $$begin if current_database() not in ('central_test','central_receipt_restore') then raise exception 'Disposable database required';end if;end $$;
begin;
select set_config('qa.recovery_timestamp',(select reported_at::text from branchline_private.inventory_write_receipts limit 1),false);
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
select public.branchline_import_inventory_once('import_unified_inventory',jsonb_build_object(
'p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',current_setting('qa.recovery_timestamp')::timestamptz,
'p_files','Synthetic Restore.xlsx','p_items',jsonb_build_array(
jsonb_build_object('barcode','00000528','description','QA SERIAL PRODUCT','quantity',1,'serialized',true,'source_location','STG','serials',jsonb_build_array(jsonb_build_object('serial','QA-RESTORE-SERIAL','received_on',(current_setting('qa.recovery_timestamp')::timestamptz at time zone 'Asia/Manila')::date))),
jsonb_build_object('barcode','00000529','description','QA NONSERIAL PRODUCT','quantity',4,'serialized',false,'source_location','STG','serials','[]'::jsonb))));
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
select public.branchline_save_sale_once('00000000-0000-0000-0000-000000000079',jsonb_build_object('p_customer_name','Synthetic Restore Customer','p_invoice_number','QA-RESTORE-RECEIPT','p_sold_on',(current_setting('qa.recovery_timestamp')::timestamptz at time zone 'Asia/Manila')::date,'p_lines','[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,'p_payment_mode','CASH','p_city','Synthetic City','p_barangay','Synthetic Barangay','p_serials','[]'::jsonb,'p_fulfillment_method','pickup'));
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $$declare p uuid;r jsonb;begin
 p:=(public.branchline_begin_import_plan(repeat('b',64),1,false)->>'id')::uuid;
 r:=public.branchline_import_plan_step(p,0,'import_unified_products',jsonb_build_object('p_items',jsonb_build_array(jsonb_build_object('barcode','00000529','brand','QA','description','QA RESTORED CATALOG','srp',100))));
 if (r->>'products')::int<>1 then raise exception 'Unexpected catalog receipt';end if;
end $$;
reset role;
do $$begin
 if (select count(*) from branchline_private.sale_write_receipts)<>1 or (select count(*) from branchline_private.inventory_write_receipts)<>1 or (select count(*) from branchline_private.import_recovery_steps)<>1 then raise exception 'Durable receipt count changed';end if;
 if (select count(*) from public.sales where invoice_number='QA-RESTORE-RECEIPT')<>1 then raise exception 'Duplicate sale after restore';end if;
 if (select quantity from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011' and barcode='00000529')<>3 then raise exception 'Stock deducted more than once';end if;
end $$;
commit;
