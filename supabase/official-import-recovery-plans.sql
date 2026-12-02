-- Official candidate: durable import plans and atomic per-step receipts.
-- Install after the inventory receipt functions and existing import writers.
-- No raw source data is persisted in this ledger.
create schema if not exists branchline_private;
create table if not exists branchline_private.import_recovery_plans (
 id uuid primary key default gen_random_uuid(), actor_id uuid not null, dealer_id uuid not null,
 actor_role text not null, digest text not null check(digest ~ '^[0-9a-f]{64}$'),
 total_steps integer not null check(total_steps between 1 and 10000),
 generation integer not null check(generation>0), created_at timestamptz not null default now(),
 unique(actor_id,dealer_id,digest,generation)
);
create table if not exists branchline_private.import_recovery_steps (
 plan_id uuid not null references branchline_private.import_recovery_plans(id),
 step_index integer not null check(step_index>=0), operation text not null,
 request_hash bytea not null, batch_id uuid, snapshot_id uuid, result jsonb not null,
 created_at timestamptz not null default now(), primary key(plan_id,step_index)
);
alter table branchline_private.import_recovery_plans enable row level security;
alter table branchline_private.import_recovery_steps enable row level security;
revoke all on branchline_private.import_recovery_plans,branchline_private.import_recovery_steps from public,anon,authenticated;
create or replace function public.branchline_begin_import_plan(p_digest text,p_steps integer,p_new boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare a public.profiles%rowtype; p branchline_private.import_recovery_plans%rowtype; n integer:=0; g integer:=1;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if auth.uid() is null or not found or a.role not in ('admin','manager','district_manager','inventory_controller','stock_custodian') then raise exception using errcode='42501',message='Import access required';end if;
 if p_digest is null or p_digest !~ '^[0-9a-f]{64}$' or p_steps is null or p_steps not between 1 and 10000 then raise exception using errcode='22023',message='Invalid reviewed import identity';end if;
 perform pg_advisory_xact_lock(hashtextextended('branchline-import-plan:'||a.id::text||':'||a.dealer_id::text||':'||p_digest,0));
 select * into p from branchline_private.import_recovery_plans where actor_id=a.id and dealer_id=a.dealer_id and digest=p_digest order by generation desc limit 1 for update;
 if found then
  if p.actor_role is distinct from a.role or p.total_steps<>p_steps then raise exception using errcode='42501',message='Import recovery scope changed';end if;
  select count(*) into n from branchline_private.import_recovery_steps where plan_id=p.id;
  if not coalesce(p_new,false) or n<p.total_steps then return jsonb_build_object('id',p.id,'committed',n,'complete',n=p.total_steps);end if;
  g:=p.generation+1;
 end if;
 insert into branchline_private.import_recovery_plans(actor_id,dealer_id,actor_role,digest,total_steps,generation)
 values(a.id,a.dealer_id,a.role,p_digest,p_steps,g) returning * into p;
 return jsonb_build_object('id',p.id,'committed',0,'complete',false);
end $function$;
create or replace function public.branchline_import_plan_step(p_plan uuid,p_index integer,p_operation text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $function$
declare a public.profiles%rowtype; p branchline_private.import_recovery_plans%rowtype;
 r branchline_private.import_recovery_steps%rowtype; h bytea; sig text; n integer;
 batch uuid; snapshot uuid; branch uuid; result jsonb; count_key text; expected_kind text;
begin
 select * into a from public.profiles where id=auth.uid() and active;
 if auth.uid() is null or not found then raise exception using errcode='42501',message='Active account required';end if;
 select * into p from branchline_private.import_recovery_plans where id=p_plan and actor_id=a.id and dealer_id=a.dealer_id and actor_role=a.role for update;
 if not found then raise exception using errcode='42501',message='Import plan not available to this account';end if;
 if p_index is null or p_index<0 or p_index>=p.total_steps or jsonb_typeof(p_payload) is distinct from 'object' then raise exception using errcode='22023',message='Invalid import step';end if;
 sig:=case p_operation
 when 'import_products' then 'public.import_products(jsonb)'
 when 'import_unified_products' then 'public.import_unified_products(jsonb)'
 when 'import_sales_history' then 'public.import_sales_history(uuid,text,text,jsonb)'
 when 'import_unified_sales_history' then 'public.import_unified_sales_history(uuid,text,text,jsonb)'
 when 'import_daily_history' then 'public.import_daily_history(uuid,text,text,uuid,jsonb)'
 when 'import_daily_history_with_payments' then 'public.import_daily_history_with_payments(uuid,text,text,uuid,jsonb)'
 when 'import_unified_inventory' then 'public.branchline_import_inventory_once(text,jsonb)'
 else null end;
 if sig is null or to_regprocedure(sig) is null or not coalesce(has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE'),false) then raise exception using errcode='42501',message='Import operation unavailable';end if;
 if p_operation='import_unified_inventory' then
  branch:=(p_payload->>'p_branch')::uuid;
  if branch is null or not exists(select 1 from public.branches where id=branch and dealer_id=a.dealer_id) or not coalesce(public.can_manage_inventory(branch),false) then raise exception using errcode='42501',message='Inventory branch access required';end if;
 else
  if a.role<>'admin' or not coalesce(public.is_dealer_admin(a.dealer_id),false) then raise exception using errcode='42501',message='Administrator required';end if;
 end if;
 if p_operation in ('import_sales_history','import_unified_sales_history','import_daily_history','import_daily_history_with_payments') then
  batch:=(p_payload->>'p_batch')::uuid;
  expected_kind:=case when p_operation in ('import_daily_history','import_daily_history_with_payments') then 'daily' else 'sales' end;
  if batch is null then raise exception using errcode='22023',message='Import batch required';end if;
 end if;
 h:=sha256(convert_to(jsonb_build_array(p_operation,p_payload)::text,'UTF8'));
 select * into r from branchline_private.import_recovery_steps where plan_id=p.id and step_index=p_index;
 if found then
  if r.operation is distinct from p_operation or r.request_hash is distinct from h then raise exception using errcode='22023',message='Reviewed import step differs from committed receipt';end if;
  if r.batch_id is not null and not exists(select 1 from public.sales_import_batches b where b.id=r.batch_id and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception using errcode='P0001',message='Original import batch was removed; reconcile and start a separately reviewed import';end if;
  if r.snapshot_id is not null and not exists(select 1 from public.inventory_snapshots s where s.id=r.snapshot_id and s.branch_id=branch) then raise exception using errcode='P0001',message='Original snapshot receipt requires reconciliation';end if;
  return r.result;
 end if;
 select count(*) into n from branchline_private.import_recovery_steps where plan_id=p.id;
 if p_index<>n then raise exception using errcode='22023',message='Recover preceding steps in order before continuing';end if;
 if batch is not null and exists(select 1 from branchline_private.import_recovery_steps where plan_id=p.id and batch_id=batch) and not exists(select 1 from public.sales_import_batches b where b.id=batch and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception using errcode='P0001',message='Original import batch was removed; reconcile before continuing';end if;
 case p_operation
 when 'import_products' then result:=public.import_products(p_payload->'p_items');count_key:='products';
 when 'import_unified_products' then result:=public.import_unified_products(p_payload->'p_items');count_key:='products';
 when 'import_sales_history' then result:=public.import_sales_history(batch,p_payload->>'p_label',p_payload->>'p_file',p_payload->'p_sales');count_key:='sales';
 when 'import_unified_sales_history' then result:=public.import_unified_sales_history(batch,p_payload->>'p_label',p_payload->>'p_file',p_payload->'p_sales');count_key:='sales';
 when 'import_daily_history' then result:=public.import_daily_history(batch,p_payload->>'p_label',p_payload->>'p_file',(p_payload->>'p_branch')::uuid,p_payload->'p_rows');count_key:='days';
 when 'import_daily_history_with_payments' then result:=public.import_daily_history_with_payments(batch,p_payload->>'p_label',p_payload->>'p_file',(p_payload->>'p_branch')::uuid,p_payload->'p_rows');count_key:='days';
 when 'import_unified_inventory' then snapshot:=public.branchline_import_inventory_once('import_unified_inventory',p_payload);result:=to_jsonb(snapshot);
 end case;
 if count_key is not null and (jsonb_typeof(result->count_key) is distinct from 'number' or (result->>count_key)::numeric<0 or trunc((result->>count_key)::numeric)<>(result->>count_key)::numeric) then raise exception 'Invalid import writer receipt';end if;
 if count_key is null and snapshot is null then raise exception 'Invalid inventory receipt';end if;
 if batch is not null and not exists(select 1 from public.sales_import_batches b where b.id=batch and b.dealer_id=a.dealer_id and b.kind=expected_kind) then raise exception 'Import writer returned no valid batch';end if;
 insert into branchline_private.import_recovery_steps(plan_id,step_index,operation,request_hash,batch_id,snapshot_id,result)
 values(p.id,p_index,p_operation,h,batch,snapshot,result);
 return result;
end $function$;
revoke all on function public.branchline_begin_import_plan(text,integer,boolean),public.branchline_import_plan_step(uuid,integer,text,jsonb) from public,anon;
grant execute on function public.branchline_begin_import_plan(text,integer,boolean),public.branchline_import_plan_step(uuid,integer,text,jsonb) to authenticated;
