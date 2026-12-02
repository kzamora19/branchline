\set ON_ERROR_STOP on
begin;
do $$begin
 if current_database()<>'central_test' then raise exception 'Disposable fixture required';end if;
 if has_table_privilege('authenticated','branchline_private.inventory_write_receipts','select') or has_function_privilege('anon','public.branchline_import_inventory_once(text,jsonb)','execute') then raise exception 'Inventory receipt permissions unsafe';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
do $qa$
declare a uuid;b uuid;c uuid;q jsonb; newer jsonb; rejected boolean:=false; t timestamptz:=now()-interval '2 days';
begin
 q:=jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',t,'p_files','Synthetic Stock + Serials.xlsx','p_items',jsonb_build_array(
 jsonb_build_object('barcode','00000528','description','QA SERIAL PRODUCT','quantity',1,'serialized',true,'source_location','STG','serials',jsonb_build_array(jsonb_build_object('serial','QA-RECOVER-SERIAL','received_on',(t at time zone 'Asia/Manila')::date))),
 jsonb_build_object('barcode','00000529','description','QA NONSERIAL PRODUCT','quantity',4,'serialized',false,'source_location','STG','serials','[]'::jsonb)));
 a:=public.branchline_import_inventory_once('import_inventory',q);
 b:=public.branchline_import_inventory_once('import_inventory',q);
 if a is null or a is distinct from b then raise exception 'Legacy snapshot replay did not recover receipt';end if;
 begin perform public.branchline_import_inventory_once('import_inventory',jsonb_set(q,'{p_items,1,quantity}','5'));exception when SQLSTATE '22023' then rejected:=true;end;
 if not rejected then raise exception 'Changed same-timestamp snapshot accepted';end if;
 newer:=jsonb_set(q,'{p_reported_at}',to_jsonb(t+interval '1 day'));
 c:=public.branchline_import_inventory_once('import_unified_inventory',newer);
 if c is null or c=a or c is distinct from public.branchline_import_inventory_once('import_unified_inventory',newer) then raise exception 'Unified snapshot replay did not recover receipt';end if;
 rejected:=false;
 begin perform public.branchline_import_inventory_once('import_inventory',jsonb_set(q,'{p_reported_at}',to_jsonb(t-interval '1 hour')));exception when unique_violation then rejected:=true;end;
 if not rejected then raise exception 'Legacy stale snapshot accepted';end if;
 rejected:=false;
 begin perform public.branchline_import_inventory_once('import_inventory',jsonb_set(jsonb_set(q,'{p_reported_at}',to_jsonb(now())),'{p_items,0,source_location}','"CAU"'));exception when others then rejected:=true;end;
 if not rejected then raise exception 'Foreign stock report accepted';end if;
end $qa$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
do $$declare denied boolean:=false;begin
 begin perform public.branchline_import_inventory_once('import_inventory',jsonb_build_object('p_branch','00000000-0000-0000-0000-000000000011','p_reported_at',now(),'p_files','QA','p_items','[]'::jsonb));exception when insufficient_privilege then denied:=true;end;
 if not denied then raise exception 'Unauthorized PS could import inventory';end if;
end $$;
reset role;
do $$begin
 if (select count(*) from branchline_private.inventory_write_receipts)<>2 or (select count(*) from public.inventory_events)<>2 then raise exception 'Duplicate or rolled-back snapshot side effects';end if;
 if (select count(*) from public.inventory_snapshots)<>3 then raise exception 'Unexpected snapshot count';end if;
 if (select quantity from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011' and barcode='00000529')<>4 then raise exception 'Stock quantity changed across retries';end if;
 if (select count(*) from public.inventory_serials where branch_id='00000000-0000-0000-0000-000000000011' and serial='QA-RECOVER-SERIAL' and status='available')<>1 then raise exception 'Serial replay duplicated or lost record';end if;
end $$;
rollback;
select 'PASS: legacy and unified inventory receipt replay, same-time conflict, stale rejection, source branch and actor authorization, serial and stock consistency' as evidence;
