\set ON_ERROR_STOP on
-- Only run against the disposable CI fixture. Verify restored evidence AND
-- original actor authorization without exposing confidential prices.
do $$
begin
 if current_database() not in ('central_test','central_restore') then raise exception 'Disposable fixture database required';end if;
 if (select count(*) from public.sales)<>1 then raise exception 'Expected exactly one committed sale';end if;
 if (select count(*) from public.inventory_stock where quantity=1)<>2 then raise exception 'Stock changed across backup';end if;
 if (select count(*) from public.central_promotion_sale_refs)<>1 then raise exception 'Receipt missing';end if;
 if has_table_privilege('authenticated','public.central_promotion_sale_tickets','insert') or has_function_privilege('authenticated','public.central_promotion_install_ticket(uuid,jsonb)','execute') then raise exception 'Restored privileges unsafe';end if;
 if not (select relrowsecurity from pg_class where oid='public.central_promotion_sale_tickets'::regclass) then raise exception 'Restored ticket RLS disabled';end if;
end;$$;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000022',false);
set role authenticated;
do $$
declare r jsonb;
begin
 r:=public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000041');
 if r->>'sale_id' is null or (r->>'safe_to_discard')::boolean is distinct from false then raise exception 'Committed receipt lost';end if;
 r:=public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000042');
 if (r->>'safe_to_discard')::boolean is distinct from true or r->>'sale_id' is not null then raise exception 'Rolled-back receipt changed';end if;
end;$$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000023',false);
set role authenticated;
do $$
begin
 if (public.central_promotion_recover_ticket('00000000-0000-0000-0000-000000000041')->>'found')::boolean is distinct from false then raise exception 'Foreign receipt exposed after restoration';end if;
end;$$;
reset role;

-- Retain dependent sale effects, not just the header.
do $ledger$
begin
 if (select count(*) from public.inventory_sale_allocations)<>2 then raise exception 'Restored stock allocation count changed';end if;
 if (select count(*) from public.sale_lines)<>2 or (select sum(selling_price*quantity) from public.sale_lines) is distinct from 199.95::numeric then raise exception 'Restored invoice line totals changed';end if;
 if (select count(*) from public.sale_serials)<>1 then raise exception 'Restored serial receipt count changed';end if;
 if (select status from public.inventory_serials where serial='SYNTHETIC-SERIAL-A') is distinct from 'sold' or (select status from public.inventory_serials where serial='SYNTHETIC-SERIAL-B') is distinct from 'available' then raise exception 'Restored serial states changed';end if;
 if (select count(*) from public.sale_delivery_guaranties)<>1 or (select amount from public.sale_delivery_guaranties) is distinct from 25.50::numeric then raise exception 'Restored delivery guaranty changed';end if;
 if (select fulfillment_method from public.sales) is distinct from 'delivery' then raise exception 'Restored fulfillment method changed';end if;
 if (select source_snapshot->>'payment_profile' from public.central_promotion_sale_refs) is distinct from 'card_straight_tag_this_v1' then raise exception 'Restored payment profile changed';end if;
 if exists(select 1 from public.central_promotion_sale_refs where source_snapshot ? 'cash_price' or source_snapshot->>'source_excerpt' like '%179.95%') then raise exception 'Restored receipt exposes confidential cash price';end if;
end;
$ledger$;
