-- Disposable test: legacy write pause during client cutback. Never run on a real project.
\set ON_ERROR_STOP on
do $$begin
 if current_database() <> 'central_test' then raise exception 'Disposable fixture required';end if;
end $$;
begin;
do $$begin
 if exists(select 1 from branchline_private.legacy_write_pause where paused) then raise exception 'Install must not pause writes';end if;
 if has_table_privilege('authenticated','branchline_private.legacy_write_pause','select')
 or has_function_privilege('authenticated','branchline_private.set_legacy_write_pause(text,boolean,text)','execute')
 or has_function_privilege('anon','branchline_private.set_legacy_write_pause(text,boolean,text)','execute') then
  raise exception 'Pause controls exposed to clients';end if;
end $$;
create temporary table pause_before as
select id, to_jsonb(s) as sale from public.sales s;
create temporary table pause_snapshot_count as select count(*) as n from public.inventory_snapshots;
-- Synthetic unrelated RPC standing in for writers such as returns.
create function public.qa_unrelated_sale_writer(p_invoice text) returns void language plpgsql security definer set search_path='' as
$$begin update public.sales set city=city where invoice_number=p_invoice;end$$;
grant execute on function public.qa_unrelated_sale_writer(text) to authenticated;
select branchline_private.set_legacy_write_pause('sales', true, 'Synthetic legacy client cutback');
select branchline_private.set_legacy_write_pause('inventory', true, 'Synthetic legacy client cutback');

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $qa$
declare blocked boolean := false; a uuid; b uuid; d date := (now() at time zone 'Asia/Manila')::date;
 q jsonb := jsonb_build_object('p_customer_name','Synthetic Pause Customer','p_invoice_number','QA-PAUSE-RECEIPT','p_sold_on',d,'p_lines','[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,'p_payment_mode','CASH','p_city','Synthetic City','p_barangay','Synthetic Barangay','p_serials','[]'::jsonb,'p_fulfillment_method','pickup');
begin
 begin
  perform public.save_sale_with_delivery('Synthetic Legacy Customer','QA-PAUSED-LEGACY',d,
   '[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,null,'CASH','Synthetic City','Synthetic Barangay','[]'::jsonb,false,'pickup',null);
 exception when sqlstate '55P03' then blocked := true; end;
 if not blocked then raise exception 'Paused legacy sale writer was accepted';end if;
 blocked := false;
 begin update public.sales set customer_name='Tampered' where invoice_number='QA-RESTORE-RECEIPT';
 exception when sqlstate '55P03' or insufficient_privilege then blocked := true; end;
 -- RLS may filter the row instead of raising; the record check below covers both.
 a := public.branchline_save_sale_once('00000000-0000-0000-0000-000000000091', q);
 b := public.branchline_save_sale_once('00000000-0000-0000-0000-000000000091', q);
 if a is null or a is distinct from b then raise exception 'Receipt replay changed while paused';end if;
 blocked := false;
 begin perform public.branchline_save_sale_once('00000000-0000-0000-0000-000000000092', q);
 exception when unique_violation then blocked := true; end;
 if not blocked then raise exception 'Duplicate invoice accepted while paused';end if;
 perform public.qa_unrelated_sale_writer('QA-RESTORE-RECEIPT');
end $qa$;
reset role;

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
do $qa$
declare blocked boolean := false; s uuid; t timestamptz := now() - interval '1 minute';
 items jsonb := jsonb_build_array(
  jsonb_build_object('barcode','00000528','description','QA SERIAL PRODUCT','quantity',1,'serialized',true,'source_location','STG','serials',jsonb_build_array(jsonb_build_object('serial','QA-RESTORE-SERIAL','received_on',(t at time zone 'Asia/Manila')::date))),
  jsonb_build_object('barcode','00000529','description','QA NONSERIAL PRODUCT','quantity',4,'serialized',false,'source_location','STG','serials','[]'::jsonb));
begin
 begin perform public.import_inventory('00000000-0000-0000-0000-000000000011', t, 'Synthetic Paused.xlsx', items);
 exception when sqlstate '55P03' then blocked := true; end;
 if not blocked then raise exception 'Paused legacy inventory import was accepted';end if;
 s := public.branchline_import_inventory_once('import_inventory', jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',t,'p_files','Synthetic Receipt.xlsx','p_items',items));
 if s is null or s is distinct from public.branchline_import_inventory_once('import_inventory', jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',t,'p_files','Synthetic Receipt.xlsx','p_items',items)) then
  raise exception 'Inventory receipt path failed while paused';end if;
end $qa$;
reset role;

do $$begin
 if exists(select 1 from pause_before b left join public.sales s on s.id=b.id where to_jsonb(s) is distinct from b.sale) then
  raise exception 'Existing sales changed while paused';end if;
 if exists(select 1 from public.sales where invoice_number='QA-PAUSED-LEGACY') then raise exception 'Legacy sale persisted';end if;
 if (select count(*) from public.sales where invoice_number='QA-PAUSE-RECEIPT')<>1 then raise exception 'Receipt sale not saved exactly once';end if;
 if (select count(*) from public.inventory_snapshots)<>(select n+1 from pause_snapshot_count) then raise exception 'Only the receipt snapshot may persist';end if;
end $$;
-- Owner maintenance is never paused.
update public.sales set city=city where invoice_number='QA-RESTORE-RECEIPT';

select branchline_private.set_legacy_write_pause('sales', false, 'Compatible build verified (synthetic)');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $qa$begin
 if public.save_sale_with_delivery('Synthetic Legacy Customer','QA-RESUMED-LEGACY',(now() at time zone 'Asia/Manila')::date,
  '[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,null,'CASH','Synthetic City','Synthetic Barangay','[]'::jsonb,false,'pickup',null) is null then
  raise exception 'Resumed legacy writer failed';end if;
end $qa$;
reset role;
do $$begin
 if (select count(*) from branchline_private.legacy_write_pause_audit)<>3 then raise exception 'Pause changes not audited';end if;
end $$;
rollback;
select 'PASS: paused legacy writers and raw DML rejected; receipt paths, unrelated RPCs and existing records preserved' as evidence;
