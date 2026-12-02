-- Candidate release prerequisite checks; no mutation. Intended for psql.
\set ON_ERROR_STOP on
do $preflight$
declare sig text; relation text;
begin
 if current_setting('server_version_num')::int<160000 then raise exception 'PostgreSQL 16+ required by tested release';end if;
 foreach sig in array array[
 'public.save_sale_with_delivery(text,text,date,jsonb,uuid,text,text,text,jsonb,boolean,text,numeric)',
 'public.save_promotion_sale(uuid,numeric,boolean,text,text,date,jsonb,text,text,text,jsonb,text,numeric)',
 'public.save_promotion_sales(jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric)',
 'public.edit_sale_with_promotions(uuid,jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,boolean)',
 'public.update_bundle_sale(uuid,timestamptz,jsonb,text,text,date,jsonb,text,text,text,jsonb,text,numeric,boolean)',
 'public.import_inventory(uuid,timestamptz,text,jsonb)',
 'public.import_unified_inventory(uuid,timestamptz,text,jsonb)',
 'public.import_products(jsonb)','public.import_unified_products(jsonb)',
 'public.import_sales_history(uuid,text,text,jsonb)','public.import_unified_sales_history(uuid,text,text,jsonb)',
 'public.import_daily_history(uuid,text,text,uuid,jsonb)','public.import_daily_history_with_payments(uuid,text,text,uuid,jsonb)',
 'public.can_access_branch(uuid)','public.can_manage_inventory(uuid)','public.is_dealer_admin(uuid)'] loop
 if to_regprocedure(sig) is null or not coalesce(has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE'),false) then
 raise exception 'Missing or inaccessible existing writer prerequisite: %',sig;end if;
 end loop;
 if to_regprocedure('public.inventory_lock(uuid)') is null then raise exception 'Inventory lock missing';end if;
 foreach relation in array array['public.profiles','public.branches','public.sales','public.inventory_snapshots','public.sales_import_batches'] loop
 if to_regclass(relation) is null then raise exception 'Missing relation: %',relation;end if;
 end loop;
end $preflight$;
