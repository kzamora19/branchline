-- Candidate Backup Management Center for Branchline System Health (Sales Tracker project).
-- Metadata only: no backup contents, object paths, manifests, digests, keys or credentials.
-- Readers must be active administrators AND explicitly listed operators. The private
-- runner reports through owner/service_role-only functions. Do not apply to production
-- before release approval.
create schema if not exists branchline_private;

create table if not exists branchline_private.backup_center_operators (
 user_id uuid primary key, added_at timestamptz not null default now(), added_by text not null default session_user
);
create table if not exists branchline_private.backup_center_sources (
 source_group text primary key check (source_group in ('sales','ptg','megaframe','flyer')),
 last_verified_capture_at timestamptz, last_restore_verified_at timestamptz,
 last_ciphertext_bytes bigint check (last_ciphertext_bytes >= 0),
 last_duration_seconds integer check (last_duration_seconds >= 0),
 updated_at timestamptz not null default now()
);
create table if not exists branchline_private.backup_center_runs (
 id uuid primary key,
 kind text not null check (kind in ('daily_database','weekly_full','pre_release','manual','restore_verification')),
 trigger text not null check (trigger in ('scheduled','backup_now','operator')),
 started_at timestamptz not null, finished_at timestamptz,
 outcome text not null check (outcome in ('running','succeeded','failed','skipped_overlap')),
 sources text[] not null check (sources <@ array['sales','ptg','megaframe','flyer']::text[] and cardinality(sources) between 1 and 4),
 ciphertext_bytes bigint check (ciphertext_bytes >= 0), duration_seconds integer check (duration_seconds >= 0),
 attempt smallint not null default 1 check (attempt between 1 and 5),
 failure_code text check (failure_code ~ '^[A-Z][A-Z0-9_]{2,63}$'),
 check ((outcome = 'failed') = (failure_code is not null))
);
alter table branchline_private.backup_center_sources add column if not exists last_full_capture_at timestamptz;
create index if not exists backup_center_runs_started on branchline_private.backup_center_runs(started_at desc);
create table if not exists branchline_private.backup_center_state (
 id boolean primary key default true check (id),
 used_bytes bigint check (used_bytes >= 0), limit_bytes bigint check (limit_bytes > 0),
 retention jsonb not null default '{}'::jsonb, schedule jsonb not null default '[]'::jsonb,
 updated_at timestamptz not null default now()
);
alter table branchline_private.backup_center_state add column if not exists drive jsonb not null default '{}'::jsonb;
alter table branchline_private.backup_center_state add column if not exists egress jsonb not null default '{}'::jsonb;
alter table branchline_private.backup_center_state add column if not exists last_runner_poll_at timestamptz;
create table if not exists branchline_private.backup_center_requests (
 id uuid primary key default gen_random_uuid(),
 kind text not null check (kind in ('manual','pre_release')),
 reason text not null check (length(btrim(reason)) between 8 and 200),
 requested_by uuid not null, requested_at timestamptz not null default now(),
 state text not null default 'pending' check (state in ('pending','claimed','succeeded','failed','expired')),
 claimed_at timestamptz, finished_at timestamptz, run_id uuid
);
create unique index if not exists backup_center_one_active_request
 on branchline_private.backup_center_requests((true)) where state in ('pending','claimed');
insert into branchline_private.backup_center_state(id) values (true) on conflict (id) do nothing;
alter table branchline_private.backup_center_operators enable row level security;
alter table branchline_private.backup_center_sources enable row level security;
alter table branchline_private.backup_center_runs enable row level security;
alter table branchline_private.backup_center_state enable row level security;
alter table branchline_private.backup_center_requests enable row level security;
revoke all on branchline_private.backup_center_operators, branchline_private.backup_center_sources,
 branchline_private.backup_center_runs, branchline_private.backup_center_state,
 branchline_private.backup_center_requests from public, anon, authenticated;

create or replace function branchline_private.backup_center_require_operator() returns uuid
language plpgsql stable security definer set search_path='' as $function$
begin
 if auth.uid() is null
  or not exists(select 1 from public.profiles where id = auth.uid() and active and role = 'admin')
  or not exists(select 1 from branchline_private.backup_center_operators where user_id = auth.uid()) then
  raise exception using errcode='42501', message='Backup Management Center requires an authorized administrator';
 end if;
 return auth.uid();
end $function$;
revoke all on function branchline_private.backup_center_require_operator() from public, anon, authenticated;

create or replace function public.branchline_backup_center() returns jsonb
language plpgsql stable security definer set search_path='' as $function$
declare v_now timestamptz := now();
begin
 perform branchline_private.backup_center_require_operator();
 return jsonb_build_object(
  'generated_at', v_now,
  'request_ready', coalesce((select last_runner_poll_at > v_now - interval '35 minutes' from branchline_private.backup_center_state where id=true),false),
  'last_runner_poll_at', (select last_runner_poll_at from branchline_private.backup_center_state where id=true),
  'sources', (select coalesce(jsonb_agg(jsonb_build_object(
    'source_group', e.g,
    'last_verified_capture_at', s.last_verified_capture_at,
    'last_full_capture_at', s.last_full_capture_at,
    'last_restore_verified_at', s.last_restore_verified_at,
    'last_ciphertext_bytes', s.last_ciphertext_bytes,
    'last_duration_seconds', s.last_duration_seconds,
    'status', case
     when s.last_verified_capture_at is null then 'NO_BACKUP'
     when s.last_verified_capture_at < v_now - interval '48 hours' then 'STALE'
     when s.last_full_capture_at is null then 'NO_FULL_BACKUP'
     when s.last_full_capture_at < v_now - interval '8 days' then 'FULL_SET_STALE'
     when s.last_restore_verified_at is null then 'RESTORE_NOT_VERIFIED'
     when s.last_restore_verified_at < v_now - interval '31 days' then 'RESTORE_REHEARSAL_DUE'
     else 'VERIFIED_WITHIN_POLICY' end) order by e.o), '[]'::jsonb)
   from (values ('sales',1),('ptg',2),('megaframe',3),('flyer',4)) e(g,o)
   left join branchline_private.backup_center_sources s on s.source_group = e.g),
  'runs', (select coalesce(jsonb_agg(to_jsonb(r) order by r.started_at desc), '[]'::jsonb) from (
   select id, kind, trigger, started_at, finished_at, outcome, sources, ciphertext_bytes, duration_seconds, attempt, failure_code
   from branchline_private.backup_center_runs order by started_at desc limit 30) r),
  'capacity', (select jsonb_build_object('used_bytes', used_bytes, 'limit_bytes', limit_bytes, 'updated_at', updated_at)
   from branchline_private.backup_center_state),
  'retention', (select retention from branchline_private.backup_center_state),
  'schedule', (select schedule from branchline_private.backup_center_state),
  'drive', (select drive from branchline_private.backup_center_state),
  'egress', (select egress from branchline_private.backup_center_state),
  'request', (select jsonb_build_object('id', id, 'kind', kind, 'state', state, 'requested_at', requested_at, 'finished_at', finished_at)
   from branchline_private.backup_center_requests order by requested_at desc limit 1));
end $function$;
revoke all on function public.branchline_backup_center() from public, anon;
grant execute on function public.branchline_backup_center() to authenticated;

create or replace function public.branchline_request_backup_now(p_kind text, p_reason text) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare v_user uuid := branchline_private.backup_center_require_operator(); v_request branchline_private.backup_center_requests%rowtype;
begin
 if p_kind not in ('manual','pre_release') or length(btrim(coalesce(p_reason,''))) not between 8 and 200 then
  raise exception using errcode='22023', message='Choose manual or pre-release and give a reason of 8 to 200 characters';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('branchline-backup-center-request', 0));
 if not exists(select 1 from branchline_private.backup_center_state where id=true and last_runner_poll_at > now()-interval '35 minutes') then
  raise exception using errcode='55P03', message='The private backup runner has not checked in recently. Back Up Now is unavailable until it reconnects.';
 end if;
 select * into v_request from branchline_private.backup_center_requests where state in ('pending','claimed');
 if found then
  return jsonb_build_object('id', v_request.id, 'state', v_request.state, 'queued', false, 'message', 'A backup is already queued or running');
 end if;
 if exists(select 1 from branchline_private.backup_center_runs where outcome = 'running' and started_at > now() - interval '6 hours') then
  raise exception using errcode='55P03', message='A scheduled backup is running. Try again after it finishes.';
 end if;
 if exists(select 1 from branchline_private.backup_center_requests where requested_at > now() - interval '10 minutes') then
  raise exception using errcode='55P03', message='A backup was requested in the last 10 minutes.';
 end if;
 insert into branchline_private.backup_center_requests(kind, reason, requested_by) values (p_kind, btrim(p_reason), v_user)
  returning * into v_request;
 return jsonb_build_object('id', v_request.id, 'state', v_request.state, 'queued', true, 'message', 'Backup queued for the private runner');
end $function$;
revoke all on function public.branchline_request_backup_now(text,text) from public, anon;
grant execute on function public.branchline_request_backup_now(text,text) to authenticated;

create or replace function branchline_private.backup_runner_claim() returns jsonb
language plpgsql security definer set search_path='' as $function$
declare v_request branchline_private.backup_center_requests%rowtype;
begin
 update branchline_private.backup_center_state set last_runner_poll_at=now() where id=true;
 update branchline_private.backup_center_requests set state='expired', finished_at=now()
  where (state='pending' and requested_at < now() - interval '24 hours') or (state='claimed' and claimed_at < now() - interval '12 hours');
 update branchline_private.backup_center_requests set state='claimed', claimed_at=now()
  where id = (select id from branchline_private.backup_center_requests where state='pending' order by requested_at limit 1 for update skip locked)
  returning * into v_request;
 if not found then return null; end if;
 return jsonb_build_object('id', v_request.id, 'kind', v_request.kind);
end $function$;

create or replace function branchline_private.backup_runner_report(p jsonb) returns void
language plpgsql security definer set search_path='' as $function$
declare v_run jsonb := p->'run'; v_source jsonb; v_request uuid := nullif(p->>'request_id','')::uuid;
begin
 if jsonb_typeof(p) <> 'object' or exists(select 1 from jsonb_object_keys(p) k where k not in ('run','sources','capacity','retention','schedule','request_id'))
  or jsonb_typeof(v_run) <> 'object'
  or exists(select 1 from jsonb_object_keys(v_run) k where k not in ('id','kind','trigger','started_at','finished_at','outcome','sources','ciphertext_bytes','duration_seconds','attempt','failure_code')) then
  raise exception using errcode='22023', message='Unexpected backup report fields';
 end if;
 insert into branchline_private.backup_center_runs(id,kind,trigger,started_at,finished_at,outcome,sources,ciphertext_bytes,duration_seconds,attempt,failure_code)
 values ((v_run->>'id')::uuid, v_run->>'kind', v_run->>'trigger', (v_run->>'started_at')::timestamptz, (v_run->>'finished_at')::timestamptz,
  v_run->>'outcome', array(select jsonb_array_elements_text(v_run->'sources')), (v_run->>'ciphertext_bytes')::bigint,
  (v_run->>'duration_seconds')::integer, coalesce((v_run->>'attempt')::smallint, 1), v_run->>'failure_code')
 on conflict (id) do update set finished_at=excluded.finished_at, outcome=excluded.outcome, ciphertext_bytes=excluded.ciphertext_bytes,
  duration_seconds=excluded.duration_seconds, attempt=excluded.attempt, failure_code=excluded.failure_code
  where branchline_private.backup_center_runs.outcome = 'running'
    and branchline_private.backup_center_runs.kind = excluded.kind
    and branchline_private.backup_center_runs.trigger = excluded.trigger
    and branchline_private.backup_center_runs.started_at = excluded.started_at
    and branchline_private.backup_center_runs.sources = excluded.sources;
 -- A completed or conflicting replay must not update any associated metadata or request.
 if not found then return; end if;
 for v_source in select * from jsonb_array_elements(coalesce(p->'sources','[]'::jsonb)) loop
  if exists(select 1 from jsonb_object_keys(v_source) k where k not in ('source_group','last_verified_capture_at','last_full_capture_at','last_restore_verified_at','last_ciphertext_bytes','last_duration_seconds')) then
   raise exception using errcode='22023', message='Unexpected source fields';
  end if;
  insert into branchline_private.backup_center_sources as s(source_group,last_verified_capture_at,last_full_capture_at,last_restore_verified_at,last_ciphertext_bytes,last_duration_seconds,updated_at)
  values (v_source->>'source_group', (v_source->>'last_verified_capture_at')::timestamptz, (v_source->>'last_full_capture_at')::timestamptz, (v_source->>'last_restore_verified_at')::timestamptz,
   (v_source->>'last_ciphertext_bytes')::bigint, (v_source->>'last_duration_seconds')::integer, now())
  on conflict (source_group) do update set
   last_verified_capture_at=greatest(excluded.last_verified_capture_at, s.last_verified_capture_at),
   last_full_capture_at=greatest(excluded.last_full_capture_at, s.last_full_capture_at),
   last_restore_verified_at=greatest(excluded.last_restore_verified_at, s.last_restore_verified_at),
   last_ciphertext_bytes=case when excluded.last_verified_capture_at is not null
     and (s.last_verified_capture_at is null or excluded.last_verified_capture_at >= s.last_verified_capture_at)
     then coalesce(excluded.last_ciphertext_bytes, s.last_ciphertext_bytes) else s.last_ciphertext_bytes end,
   last_duration_seconds=case when excluded.last_verified_capture_at is not null
     and (s.last_verified_capture_at is null or excluded.last_verified_capture_at >= s.last_verified_capture_at)
     then coalesce(excluded.last_duration_seconds, s.last_duration_seconds) else s.last_duration_seconds end, updated_at=now();
 end loop;
 if p ? 'capacity' then
  if exists(select 1 from jsonb_object_keys(p->'capacity') k where k not in ('used_bytes','limit_bytes')) then
   raise exception using errcode='22023', message='Unexpected capacity fields';end if;
  update branchline_private.backup_center_state set used_bytes=(p->'capacity'->>'used_bytes')::bigint,
   limit_bytes=(p->'capacity'->>'limit_bytes')::bigint, updated_at=now();
 end if;
 if p ? 'retention' then
  if jsonb_typeof(p->'retention') <> 'object' or exists(select 1 from jsonb_each(p->'retention') e where e.key not in ('daily_days','weekly_weeks','monthly_months','protected_latest') or jsonb_typeof(e.value) <> 'number') then
   raise exception using errcode='22023', message='Unexpected retention fields';end if;
  update branchline_private.backup_center_state set retention=p->'retention', updated_at=now();
 end if;
 if p ? 'schedule' then
  if jsonb_typeof(p->'schedule') <> 'array' or exists(select 1 from jsonb_array_elements(p->'schedule') e
    where jsonb_typeof(e) <> 'object' or exists(select 1 from jsonb_object_keys(e) k where k not in ('kind','next_run_at'))
     or e->>'kind' not in ('daily_database','weekly_full','restore_verification') or (e->>'next_run_at')::timestamptz is null) then
   raise exception using errcode='22023', message='Unexpected schedule fields';end if;
  update branchline_private.backup_center_state set schedule=p->'schedule', updated_at=now();
 end if;
 if v_request is not null and v_run->>'outcome' in ('succeeded','failed') then
  update branchline_private.backup_center_requests set state=v_run->>'outcome', finished_at=now(), run_id=(v_run->>'id')::uuid
   where id=v_request and state='claimed';
 end if;
end $function$;
create or replace function branchline_private.backup_runner_drive_status(p jsonb) returns void
language plpgsql security definer set search_path='' as $function$
declare v_latest jsonb := p->'latest';
begin
 if jsonb_typeof(p) <> 'object'
  or exists(select 1 from jsonb_object_keys(p) k where k not in ('updated_at','used_bytes','budget_bytes','sets','restore_verified','latest','failure'))
  or jsonb_typeof(v_latest) <> 'object'
  or (p->>'used_bytes') !~ '^[0-9]+$'
  or (p->>'budget_bytes') !~ '^[1-9][0-9]*$'
  or (p->>'sets') !~ '^[0-9]+$'
  or (p->>'restore_verified') !~ '^[0-9]+$'
  or (p->>'updated_at')::timestamptz is null then
  raise exception using errcode='22023', message='Invalid Drive status report';
 end if;
 if exists(select 1 from jsonb_each(v_latest) e where e.key not in ('sales','ptg','megaframe','flyer')
  or jsonb_typeof(e.value) <> 'object'
  or exists(select 1 from jsonb_object_keys(e.value) k where k not in ('capture_kind','finished_at','uploaded_at','bytes','restore_verified_at'))
  or e.value->>'capture_kind' not in ('full','database')
  or (e.value->>'finished_at')::timestamptz is null
  or (e.value->>'bytes') !~ '^[0-9]+$'
  or (e.value->>'uploaded_at' is not null and (e.value->>'uploaded_at')::timestamptz is null)
  or (e.value->>'restore_verified_at' is not null and (e.value->>'restore_verified_at')::timestamptz is null)) then
  raise exception using errcode='22023', message='Invalid Drive source status';
 end if;
 if p ? 'failure' and jsonb_typeof(p->'failure') <> 'null' then
  if jsonb_typeof(p->'failure') <> 'object'
   or exists(select 1 from jsonb_object_keys(p->'failure') k where k not in ('step','code','at'))
   or p->'failure'->>'step' not in ('sync','retention','status')
   or p->'failure'->>'code' not in ('DRIVE_TRANSFER_FAILED','DRIVE_CAPACITY_GUARD','DRIVE_STATUS_FAILED')
   or (p->'failure'->>'at')::timestamptz is null then
   raise exception using errcode='22023', message='Invalid Drive failure status';
  end if;
 end if;
 update branchline_private.backup_center_state set drive=p,updated_at=now() where id=true
  and (drive->>'updated_at' is null or (p->>'updated_at')::timestamptz >= (drive->>'updated_at')::timestamptz);
end $function$;
-- Strict metadata-only egress report; no project IDs, credentials or free text.
create or replace function branchline_private.backup_runner_egress_status(p jsonb) returns void
language plpgsql security definer set search_path='' as $function$
declare v_scope jsonb; v_names text[]; v_key text;
begin
 if jsonb_typeof(p) is distinct from 'object' then raise exception using errcode='22023',message='Invalid egress report';end if;
 if (select count(*) from jsonb_object_keys(p)) <> 7
  or exists(select 1 from jsonb_object_keys(p) k where k not in ('updated_at','mode','plan_ok','provisional','scopes','vault_projected_bytes','vault_budget_bytes'))
  or coalesce(p->>'mode','') not in ('combined','organization')
  or jsonb_typeof(p->'plan_ok') is distinct from 'boolean'
  or jsonb_typeof(p->'provisional') is distinct from 'boolean'
  or jsonb_typeof(p->'scopes') is distinct from 'array'
  or (p->>'updated_at')::timestamptz is null
 then raise exception using errcode='22023',message='Invalid egress report';end if;
 foreach v_key in array array['vault_projected_bytes','vault_budget_bytes'] loop
  if coalesce(p->>v_key,'') !~ '^[0-9]{1,15}
revoke all on function branchline_private.backup_runner_drive_status(jsonb) from public, anon, authenticated;
do $$begin
 if exists(select 1 from pg_roles where rolname='service_role') then
  grant usage on schema branchline_private to service_role;
  grant execute on function branchline_private.backup_runner_claim(), branchline_private.backup_runner_report(jsonb),
   branchline_private.backup_runner_drive_status(jsonb), branchline_private.backup_runner_egress_status(jsonb) to service_role;
 end if;
end $$;
 then raise exception using errcode='22023',message='Invalid egress measurement';end if;
 end loop;
 if (p->>'vault_budget_bytes')::bigint <= 0 then raise exception using errcode='22023',message='Invalid egress budget';end if;
 for v_scope in select value from jsonb_array_elements(p->'scopes') loop
  if jsonb_typeof(v_scope) is distinct from 'object' then raise exception using errcode='22023',message='Invalid egress scope';end if;
  if (select count(*) from jsonb_object_keys(v_scope)) <> 5
   or exists(select 1 from jsonb_object_keys(v_scope) k where k not in ('name','budget_bytes','projected_bytes','logged_bytes','next_database_bytes'))
   or coalesce(v_scope->>'name','') not in ('combined','productionA','productionB')
  then raise exception using errcode='22023',message='Invalid egress scope';end if;
  foreach v_key in array array['budget_bytes','projected_bytes','logged_bytes','next_database_bytes'] loop
   if coalesce(v_scope->>v_key,'') !~ '^[0-9]{1,15}
revoke all on function branchline_private.backup_runner_drive_status(jsonb) from public, anon, authenticated;
do $$begin
 if exists(select 1 from pg_roles where rolname='service_role') then
  grant usage on schema branchline_private to service_role;
  grant execute on function branchline_private.backup_runner_claim(), branchline_private.backup_runner_report(jsonb),
   branchline_private.backup_runner_drive_status(jsonb) to service_role;
 end if;
end $$;
 then raise exception using errcode='22023',message='Invalid egress measurement';end if;
  end loop;
  if (v_scope->>'budget_bytes')::bigint <= 0 then raise exception using errcode='22023',message='Invalid egress budget';end if;
 end loop;
 select array_agg(value->>'name' order by value->>'name') into v_names from jsonb_array_elements(p->'scopes');
 if (p->>'mode'='combined' and v_names is distinct from array['combined']::text[])
  or (p->>'mode'='organization' and v_names is distinct from array['productionA','productionB']::text[])
 then raise exception using errcode='22023',message='Invalid egress scope mapping';end if;
 update branchline_private.backup_center_state set egress=p,updated_at=now() where id=true
 and (egress->>'updated_at' is null or (p->>'updated_at')::timestamptz >= (egress->>'updated_at')::timestamptz);
end $function$;
revoke all on function branchline_private.backup_runner_egress_status(jsonb) from public, anon, authenticated;
revoke all on function branchline_private.backup_runner_claim(), branchline_private.backup_runner_report(jsonb) from public, anon, authenticated;
revoke all on function branchline_private.backup_runner_drive_status(jsonb) from public, anon, authenticated;
do $$begin
 if exists(select 1 from pg_roles where rolname='service_role') then
  grant usage on schema branchline_private to service_role;
  grant execute on function branchline_private.backup_runner_claim(), branchline_private.backup_runner_report(jsonb),
   branchline_private.backup_runner_drive_status(jsonb) to service_role;
 end if;
end $$;
