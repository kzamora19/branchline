-- Disposable forward-data test: revert only the client, not the database.
\set ON_ERROR_STOP on
do $$begin
 if current_database() <> 'central_test' then raise exception 'Disposable fixture required';end if;
end $$;
begin;
-- The existing recovery seed creates a post-upgrade invoice, customer details,
-- stock snapshot, serials and catalog receipts using the candidate RPCs.
create temporary table rollback_before as
select s.id, to_jsonb(s) as sale,
 (select jsonb_agg(to_jsonb(l) order by l.id) from public.sale_lines l where l.sale_id=s.id) as lines,
 (select jsonb_agg(to_jsonb(a) order by a.barcode) from public.inventory_sale_allocations a where a.sale_id=s.id) as allocations
from public.sales s where s.invoice_number='QA-RESTORE-RECEIPT';
do $$begin
 if (select count(*) from rollback_before)<>1 then raise exception 'Post-upgrade fixture missing';end if;
 if (select sale->>'customer_name' from rollback_before)<>'Synthetic Restore Customer'
 or (select sale->>'city' from rollback_before)<>'Synthetic City'
 or (select sale->>'barangay' from rollback_before)<>'Synthetic Barangay'
 or (select lines from rollback_before) is null or (select allocations from rollback_before) is null then
 raise exception 'Post-upgrade sale/customer/allocation fixture incomplete';end if;
end $$;
create temporary table rollback_receipts as
select jsonb_build_object(
 'sale',(select jsonb_agg(to_jsonb(r) order by actor_id,request_id) from branchline_private.sale_write_receipts r),
 'inventory',(select jsonb_agg(to_jsonb(r) order by branch_id,reported_at) from branchline_private.inventory_write_receipts r),
 'plans',(select jsonb_agg(to_jsonb(r) order by id) from branchline_private.import_recovery_plans r),
 'steps',(select jsonb_agg(to_jsonb(r) order by plan_id,step_index) from branchline_private.import_recovery_steps r),
 'snapshots',(select jsonb_agg(to_jsonb(r) order by id) from public.inventory_snapshots r),
 'serials',(select jsonb_agg(to_jsonb(r) order by branch_id,barcode,serial) from public.inventory_serials r)) as evidence;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set local role authenticated;
-- Legacy reads and original RPC, with candidate schema left installed.
do $$declare old_id uuid;new_id uuid;begin
 select id into old_id from public.sales where invoice_number='QA-RESTORE-RECEIPT';
 if old_id is null then raise exception 'Legacy authorized sale read lost the newer invoice';end if;
 new_id:=public.save_sale_with_delivery('Synthetic Legacy Client Customer','QA-LEGACY-AFTER-CUTBACK',(now() at time zone 'Asia/Manila')::date,
 '[{"barcode":"00000529","srp":59.95,"selling_price":49.95,"quantity":1}]'::jsonb,null,'CASH','Synthetic City','Synthetic Barangay','[]'::jsonb,false,'pickup',null);
 if new_id is null or new_id=old_id then raise exception 'Legacy writer did not create separate invoice';end if;
end $$;
reset role;
do $$begin
 if exists(select 1 from rollback_before b left join public.sales s on s.id=b.id where to_jsonb(s) is distinct from b.sale
 or (select jsonb_agg(to_jsonb(l) order by l.id) from public.sale_lines l where l.sale_id=b.id) is distinct from b.lines
 or (select jsonb_agg(to_jsonb(a) order by a.barcode) from public.inventory_sale_allocations a where a.sale_id=b.id) is distinct from b.allocations)
 then raise exception 'Legacy operation changed post-upgrade transaction evidence';end if;
 if (select count(*) from public.sales where invoice_number='QA-LEGACY-AFTER-CUTBACK')<>1
 or (select quantity from public.inventory_stock where branch_id='00000000-0000-0000-0000-000000000011' and barcode='00000529')<>2
 then raise exception 'Legacy stock movement did not apply exactly once';end if;
 if (select evidence from rollback_receipts) is distinct from jsonb_build_object(
 'sale',(select jsonb_agg(to_jsonb(r) order by actor_id,request_id) from branchline_private.sale_write_receipts r),
 'inventory',(select jsonb_agg(to_jsonb(r) order by branch_id,reported_at) from branchline_private.inventory_write_receipts r),
 'plans',(select jsonb_agg(to_jsonb(r) order by id) from branchline_private.import_recovery_plans r),
 'steps',(select jsonb_agg(to_jsonb(r) order by plan_id,step_index) from branchline_private.import_recovery_steps r),
 'snapshots',(select jsonb_agg(to_jsonb(r) order by id) from public.inventory_snapshots r),
 'serials',(select jsonb_agg(to_jsonb(r) order by branch_id,barcode,serial) from public.inventory_serials r))
 then raise exception 'Legacy write changed durable receipts, snapshots or serials';end if;
end $$;
-- Probe is synthetic and never persists even the legacy test write.
rollback;
select 'PASS: candidate data survives legacy read and separate legacy write without schema downgrade' as evidence;
