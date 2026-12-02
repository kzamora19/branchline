-- Candidate-only inventory replacement receipt. Requires existing inventory writers
-- and role/branch access helpers. Do not apply to production before release approval.
create schema if not exists branchline_private;
create table if not exists branchline_private.inventory_write_receipts (
 dealer_id uuid not null, branch_id uuid not null, reported_at timestamptz not null,
 actor_id uuid not null, actor_role text not null, request_hash bytea not null,
 snapshot_id uuid not null, created_at timestamptz not null default now(),
 primary key(branch_id,reported_at)
);
alter table branchline_private.inventory_write_receipts enable row level security;
revoke all on branchline_private.inventory_write_receipts from public,anon,authenticated;
create or replace function public.branchline_import_inventory_once(p_operation text,p_payload jsonb)
returns uuid language plpgsql security definer set search_path='' as $function$
declare
 v_actor public.profiles%rowtype; v_branch uuid; v_reported timestamptz; v_hash bytea;
 v_saved uuid; v_signature text; v_receipt branchline_private.inventory_write_receipts%rowtype;
begin
 if auth.uid() is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception using errcode='22023',message='Authenticated inventory request required';end if;
 select * into v_actor from public.profiles where id=auth.uid() and active;
 if not found then raise exception using errcode='42501',message='Active account required';end if;
 v_signature:=case p_operation
  when 'import_inventory' then 'public.import_inventory(uuid,timestamptz,text,jsonb)'
  when 'import_unified_inventory' then 'public.import_unified_inventory(uuid,timestamptz,text,jsonb)'
  else null end;
 if v_signature is null or to_regprocedure(v_signature) is null or not coalesce(has_function_privilege('authenticated',to_regprocedure(v_signature),'EXECUTE'),false) then
  raise exception using errcode='42501',message='Inventory writer not available';end if;
 v_branch:=(p_payload->>'p_branch')::uuid;v_reported:=(p_payload->>'p_reported_at')::timestamptz;
 if v_branch is null or v_reported is null or not isfinite(v_reported) or v_reported>now()+interval '5 minutes' then
  raise exception using errcode='22023',message='Valid branch and report timestamp required';end if;
 if not exists(select 1 from public.branches where id=v_branch and dealer_id=v_actor.dealer_id) or not coalesce(public.can_manage_inventory(v_branch),false) then
  raise exception using errcode='42501',message='Inventory import is not permitted for this branch';end if;
 -- Normalize the timestamp to an instant; otherwise a different spelling of the
 -- same instant could create a conflicting fingerprint across devices.
 v_hash:=sha256(convert_to(jsonb_build_array(p_operation,p_payload-'p_reported_at',extract(epoch from v_reported))::text,'UTF8'));
 perform public.inventory_lock(v_branch);
 select * into v_receipt from branchline_private.inventory_write_receipts where branch_id=v_branch and reported_at=v_reported;
 if found then
  if (v_receipt.actor_id,v_receipt.actor_role,v_receipt.dealer_id) is distinct from (v_actor.id,v_actor.role,v_actor.dealer_id) then
   raise exception using errcode='42501',message='Existing snapshot receipt belongs to a different account or authorization; review the saved snapshot';end if;
  if v_receipt.request_hash is distinct from v_hash then
   raise exception using errcode='22023',message='Different report already saved at this timestamp; reconcile before importing';end if;
  if not exists(select 1 from public.inventory_snapshots where id=v_receipt.snapshot_id and branch_id=v_branch and reported_at=v_reported) then
   raise exception using errcode='P0001',message='Original snapshot receipt requires reconciliation';end if;
  return v_receipt.snapshot_id;
 end if;
 -- Both legacy and unified import paths reject older or equal report timestamps.
 -- This also protects against pre-existing snapshots with no new receipt.
 if exists(select 1 from public.inventory_snapshots where branch_id=v_branch and reported_at>=v_reported) then
  raise exception using errcode='23505',message='A snapshot at this time or later already exists. Use a newer complete stock report';end if;
 case p_operation
 when 'import_inventory' then v_saved:=public.import_inventory(v_branch,v_reported,p_payload->>'p_files',p_payload->'p_items');
 when 'import_unified_inventory' then v_saved:=public.import_unified_inventory(v_branch,v_reported,p_payload->>'p_files',p_payload->'p_items');
 end case;
 if v_saved is null or not exists(select 1 from public.inventory_snapshots where id=v_saved and branch_id=v_branch and reported_at=v_reported) then
  raise exception 'Inventory writer returned no valid snapshot receipt';end if;
 insert into branchline_private.inventory_write_receipts(dealer_id,branch_id,reported_at,actor_id,actor_role,request_hash,snapshot_id)
 values(v_actor.dealer_id,v_branch,v_reported,v_actor.id,v_actor.role,v_hash,v_saved);
 return v_saved;
end $function$;
revoke all on function public.branchline_import_inventory_once(text,jsonb) from public,anon;
grant execute on function public.branchline_import_inventory_once(text,jsonb) to authenticated;
