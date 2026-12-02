-- Post-install checks. Private ledgers must remain inaccessible directly.
do $verify$
declare rel text; sig text; c regclass;
begin
 foreach rel in array array['branchline_private.sale_write_receipts','branchline_private.inventory_write_receipts','branchline_private.import_recovery_plans','branchline_private.import_recovery_steps'] loop
 c:=to_regclass(rel);
 if c is null or not exists(select 1 from pg_class where oid=c and relrowsecurity) then raise exception 'Receipt RLS absent: %',rel;end if;
 if has_table_privilege('anon',c,'SELECT,INSERT,UPDATE,DELETE') or has_table_privilege('authenticated',c,'SELECT,INSERT,UPDATE,DELETE') then raise exception 'Direct receipt access: %',rel;end if;
 end loop;
 foreach sig in array array['public.branchline_save_sale_once(uuid,jsonb,timestamptz)','public.branchline_import_inventory_once(text,jsonb)','public.branchline_begin_import_plan(text,integer,boolean)','public.branchline_import_plan_step(uuid,integer,text,jsonb)'] loop
 if to_regprocedure(sig) is null or has_function_privilege('anon',to_regprocedure(sig),'EXECUTE') or not has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE') then raise exception 'RPC grants incorrect: %',sig;end if;
 if not exists(select 1 from pg_proc where oid=to_regprocedure(sig) and prosecdef and proconfig @> array['search_path=""']) then raise exception 'RPC security configuration changed: %',sig;end if;
 end loop;
end $verify$;
