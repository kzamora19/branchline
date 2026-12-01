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
