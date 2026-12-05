-- Candidate-only rollback safeguard. Installs paused=false (no behavior change).
-- During a client cutback whose build cannot retain the receipt RPCs, an operator
-- with database-owner or service_role access pauses the affected scope. While paused,
-- signed-in clients can still write through the receipt wrappers, but direct calls to
-- the legacy writers and raw table DML are rejected. Other RPCs such as returns are
-- not affected. Do not apply to production before release approval.
create schema if not exists branchline_private;
create table if not exists branchline_private.legacy_write_pause (
 scope text primary key check (scope in ('sales','inventory')),
 paused boolean not null default false,
 reason text,
 changed_at timestamptz not null default now(),
 changed_by text not null default current_user
);
create table if not exists branchline_private.legacy_write_pause_audit (
 id bigint generated always as identity primary key,
 scope text not null, paused boolean not null, reason text,
 changed_at timestamptz not null default now(), changed_by text not null default current_user
);
alter table branchline_private.legacy_write_pause enable row level security;
alter table branchline_private.legacy_write_pause_audit enable row level security;
revoke all on branchline_private.legacy_write_pause, branchline_private.legacy_write_pause_audit from public, anon, authenticated;
insert into branchline_private.legacy_write_pause(scope) values ('sales'),('inventory') on conflict (scope) do nothing;

create or replace function branchline_private.enforce_legacy_write_pause()
returns trigger language plpgsql security definer set search_path='' as $function$
declare v_scope text := tg_argv[0]; v_stack text; v_writers text;
begin
 if coalesce(current_setting('role', true), '') not in ('authenticated', 'anon') then
  return coalesce(new, old);
 end if;
 if not coalesce((select paused from branchline_private.legacy_write_pause where scope = v_scope), false) then
  return coalesce(new, old);
 end if;
 get diagnostics v_stack = pg_context;
 -- The receipt wrappers keep the duplicate-write safeguards, so their writes pass.
 if v_stack ~ '(^|[ ."])(branchline_save_sale_once|branchline_import_inventory_once|branchline_import_plan_step)\(' then
  return coalesce(new, old);
 end if;
 v_writers := case v_scope
  when 'sales' then 'save_sale_with_delivery|save_promotion_sale|save_promotion_sales|edit_sale_with_promotions|update_bundle_sale|import_sales_history|import_unified_sales_history'
  else 'import_inventory|import_unified_inventory' end;
 -- Only this trigger frame on the stack means raw table DML from the client.
 if v_stack ~ ('(^|[ ."])(' || v_writers || ')\(')
    or v_stack !~ '\n.*function ' then
  raise exception using errcode = '55P03',
   message = 'Writes are paused until a compatible Branchline build is verified. Nothing was saved.',
   hint = 'Use the current Branchline build or wait for the release team to resume writes.';
 end if;
 return coalesce(new, old);
end $function$;
revoke all on function branchline_private.enforce_legacy_write_pause() from public, anon, authenticated;

drop trigger if exists z_legacy_write_pause on public.sales;
create trigger z_legacy_write_pause before insert or update or delete on public.sales
 for each row execute function branchline_private.enforce_legacy_write_pause('sales');
drop trigger if exists z_legacy_write_pause on public.sale_lines;
create trigger z_legacy_write_pause before insert or update or delete on public.sale_lines
 for each row execute function branchline_private.enforce_legacy_write_pause('sales');
drop trigger if exists z_legacy_write_pause on public.inventory_snapshots;
create trigger z_legacy_write_pause before insert or update or delete on public.inventory_snapshots
 for each row execute function branchline_private.enforce_legacy_write_pause('inventory');

create or replace function branchline_private.set_legacy_write_pause(p_scope text, p_paused boolean, p_reason text)
returns void language plpgsql security definer set search_path='' as $function$
begin
 if p_scope not in ('sales','inventory') or p_paused is null or length(btrim(coalesce(p_reason,''))) < 8 then
  raise exception using errcode='22023', message='Scope, state and a reason of at least 8 characters are required';
 end if;
 update branchline_private.legacy_write_pause set paused=p_paused, reason=p_reason, changed_at=now(), changed_by=session_user
  where scope=p_scope;
 insert into branchline_private.legacy_write_pause_audit(scope,paused,reason,changed_by) values(p_scope,p_paused,p_reason,session_user);
end $function$;
revoke all on function branchline_private.set_legacy_write_pause(text,boolean,text) from public, anon, authenticated;
do $$begin
 if exists(select 1 from pg_roles where rolname='service_role') then
  grant usage on schema branchline_private to service_role;
  grant execute on function branchline_private.set_legacy_write_pause(text,boolean,text) to service_role;
 end if;
end $$;
