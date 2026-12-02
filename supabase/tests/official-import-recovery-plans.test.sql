\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000024',false);
set local role authenticated;
do $qa$
declare p uuid; q jsonb; r jsonb; s jsonb; opened jsonb; blocked boolean; digest text:=repeat('a',64);
 branch uuid:='00000000-0000-0000-0000-000000000011';
 batch uuid:='00000000-0000-0000-0000-000000000090';
 daily uuid:='00000000-0000-0000-0000-000000000091';
begin
 opened:=public.branchline_begin_import_plan(digest,4,false);p:=(opened->>'id')::uuid;
 q:=jsonb_build_object('p_items',jsonb_build_array(jsonb_build_object('barcode','00000529','brand','QA','description','QA CATALOG','srp',100)));
 r:=public.branchline_import_plan_step(p,0,'import_unified_products',q);
 if (r->>'products')::int<>1 or r is distinct from public.branchline_import_plan_step(p,0,'import_unified_products',q) then raise exception 'Catalog receipt mismatch';end if;
 blocked:=false;begin perform public.branchline_import_plan_step(p,0,'import_unified_products',jsonb_set(q,'{p_items,0,srp}','101'));exception when SQLSTATE '22023' then blocked:=true;end;
 if not blocked then raise exception 'Changed payload accepted';end if;
 opened:=public.branchline_begin_import_plan(digest,4,true);
 if (opened->>'id')::uuid<>p or (opened->>'committed')::int<>1 then raise exception 'Incomplete plan replaced';end if;
 q:=jsonb_build_object('p_batch',batch,'p_label','QA history','p_file','QA.xlsx','p_sales',jsonb_build_array(jsonb_build_object('branch_id',branch,'invoice','QA-IMPORT-1','sold_on','2020-01-01','salespersoncode','QA-PS','ps_name','Synthetic PS','customer','Synthetic customer','payment_mode','CASH','lines','[{"barcode":"00000529","description":"QA PRODUCT","brand":"QA","srp":100,"price":90,"qty":1}]'::jsonb)));
 blocked:=false;begin perform public.branchline_import_plan_step(p,2,'import_sales_history',q);exception when SQLSTATE '22023' then blocked:=true;end;
 if not blocked then raise exception 'Out-of-order write accepted';end if;
 r:=public.branchline_import_plan_step(p,1,'import_sales_history',q);
 if (r->>'sales')::int<>1 or r is distinct from public.branchline_import_plan_step(p,1,'import_sales_history',q) then raise exception 'Historical sale receipt mismatch';end if;
 q:=jsonb_set(q,'{p_sales,0,invoice}','"QA-IMPORT-2"');
 r:=public.branchline_import_plan_step(p,2,'import_unified_sales_history',q);
 if (r->>'sales')::int<>1 or r is distinct from public.branchline_import_plan_step(p,2,'import_unified_sales_history',q) then raise exception 'Unified sale receipt mismatch';end if;
 q:=jsonb_build_object('p_batch',daily,'p_label','QA daily','p_file','QA.xlsx','p_branch',branch,'p_rows','[{"day":"2020-01-03","sales":90,"transactions":1,"walkins":2,"payment_breakdown":{"Store Operations":90,"Corporate":0,"Sub Dealer":0,"Non-Store":0,"Home Credit":0,"Credit Card":0,"Deferred":0,"Goldmine":0,"Techzone":0}}]'::jsonb);
 r:=public.branchline_import_plan_step(p,3,'import_daily_history_with_payments',q);
 if (r->>'days')::int<>1 or r is distinct from public.branchline_import_plan_step(p,3,'import_daily_history_with_payments',q) then raise exception 'Daily receipt mismatch';end if;
 opened:=public.branchline_begin_import_plan(digest,4,false);
 if (opened->>'id')::uuid<>p or not (opened->>'complete')::boolean then raise exception 'Completed plan not recoverable';end if;
 perform set_config('qa.import_plan',p::text,false);
 opened:=public.branchline_begin_import_plan(digest,4,true);
 if (opened->>'id')::uuid=p or (opened->>'committed')::int<>0 then raise exception 'Explicit fresh generation failed';end if;
end $qa$;
reset role;
do $$begin
 if (select count(*) from public.sales where invoice_number like 'QA-IMPORT-%')<>2 then raise exception 'Duplicate import sales';end if;
 if (select count(*) from public.sales where import_batch_id='00000000-0000-0000-0000-000000000090' and ps_id='00000000-0000-0000-0000-000000000022')<>2 then raise exception 'Batch or PS attribution changed';end if;
 if (select count(*) from public.branch_daily_history where batch_id='00000000-0000-0000-0000-000000000091')<>1 then raise exception 'Duplicate daily row';end if;
 if (select count(*) from branchline_private.import_recovery_steps)<>4 then raise exception 'Unexpected receipt count';end if;
 if has_table_privilege('authenticated','branchline_private.import_recovery_steps','select') or has_function_privilege('anon','public.branchline_import_plan_step(uuid,integer,text,jsonb)','execute') then raise exception 'Unsafe receipt grants';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000021',false);
set local role authenticated;
do $$declare blocked boolean:=false;begin
 begin perform public.branchline_import_plan_step(current_setting('qa.import_plan')::uuid,0,'import_unified_products','{}');exception when insufficient_privilege then blocked:=true;end;
 if not blocked then raise exception 'Other account read/write accepted';end if;
end $$;
reset role;
rollback;
select 'PASS: durable import plans, ordered recovery, stable batch, catalog, sale, daily receipts and authorization' as evidence;
