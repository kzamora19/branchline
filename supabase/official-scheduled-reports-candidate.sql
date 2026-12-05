-- Candidate: unattended delivery of completed-period management reports.
-- Nothing is sent until an administrator approves a schedule AND the owner enables the global switch.
-- Delivery mode is decided here, never by the runner:
--   dry_run (default) builds and checksums each report but sends nothing;
--   test_send delivers every report only to the server-configured test inbox (REPORT_TEST_INBOX), never to recipients;
--   live_send delivers to recipients over an approved channel. test_send and live_send are mutually exclusive.
-- Email is the only channel in this release; push payloads cannot carry a report.
-- Report contents are never stored; deliveries keep only the period, recipient, outcome and payload checksum.
create schema if not exists branchline_private;

create table if not exists branchline_private.management_report_switch (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  live_send boolean not null default false,
  test_send boolean not null default false,
  approved_channels text[] not null default '{}' check (approved_channels <@ array['email']::text[]),
  check (not live_send or enabled),
  check (not test_send or enabled),
  check (not (live_send and test_send))
);
insert into branchline_private.management_report_switch (id) values (true) on conflict (id) do nothing;

create table if not exists public.management_report_schedules (
  id uuid primary key default gen_random_uuid(),
  dealer_id uuid not null,
  kind text not null check (kind in ('daily','weekly','monthly')),
  channel text not null check (channel = 'email'),
  send_hour smallint not null check (send_hour between 7 and 20),
  branch_ids uuid[] not null default '{}',
  recipient_ids uuid[] not null check (cardinality(recipient_ids) between 1 and 20),
  active boolean not null default false,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  approved_by uuid,
  approved_at timestamptz,
  policy_version text,
  check ((approved_by is null) = (approved_at is null)),
  check (not active or approved_by is not null)
);

create table if not exists public.management_report_deliveries (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.management_report_schedules(id) on delete cascade,
  dealer_id uuid not null,
  kind text not null,
  period_from date not null,
  period_to date not null,
  recipient_id uuid not null,
  channel text not null,
  status text not null default 'queued' check (status in ('queued','sending','retry','sent','test_sent','dry_run','failed','skipped_access','cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  payload_sha256 text check (payload_sha256 is null or payload_sha256 ~ '^[0-9a-f]{64}$'),
  last_error text check (last_error is null or length(last_error) <= 300),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  unique (schedule_id, period_from, period_to, recipient_id)
);
create index if not exists management_report_deliveries_due_idx on public.management_report_deliveries(next_attempt_at)
  where status in ('queued','retry','sending');

alter table public.management_report_schedules enable row level security;
alter table public.management_report_deliveries enable row level security;
revoke all on public.management_report_schedules, public.management_report_deliveries from public, anon, authenticated;
revoke all on branchline_private.management_report_switch from public, anon, authenticated;

-- Evaluates the dealer's own access rules as the recipient, then restores the caller identity.
create or replace function branchline_private.report_recipient_ok(p_recipient uuid, p_dealer uuid, p_branches uuid[])
returns boolean language plpgsql security definer set search_path='' as $fn$
declare
  r public.profiles%rowtype;
  old_sub text := current_setting('request.jwt.claim.sub', true);
  old_claims text := current_setting('request.jwt.claims', true);
  ok boolean;
begin
  select * into r from public.profiles where id = p_recipient;
  if not found or not coalesce(r.active, false) or r.dealer_id is distinct from p_dealer
     or coalesce(r.role, '') not in ('manager','district_manager','admin') then
    return false;
  end if;
  if cardinality(p_branches) = 0 then return r.role = 'admin'; end if;
  perform set_config('request.jwt.claim.sub', p_recipient::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_recipient, 'role', 'authenticated')::text, true);
  ok := public.is_dealer_member(p_dealer) and not exists (
    select 1 from unnest(p_branches) b where not exists (select 1 from public.branches x where x.id = b and x.dealer_id = p_dealer)
      or not coalesce(public.can_access_branch(b), false));
  perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true);
  perform set_config('request.jwt.claims', coalesce(old_claims, ''), true);
  return ok;
end $fn$;

create or replace function branchline_private.report_admin() returns public.profiles
language plpgsql stable security definer set search_path='' as $fn$
declare a public.profiles%rowtype;
begin
  select * into a from public.profiles where id = auth.uid();
  if not found or not coalesce(a.active, false) or a.role is distinct from 'admin' then
    raise exception using errcode = '42501', message = 'Administrator access is required for report schedules.';
  end if;
  return a;
end $fn$;

-- Any change to cadence, channel, branches or recipients withdraws approval and deactivates the schedule.
create or replace function public.branchline_report_schedule_save(p_id uuid, p_kind text, p_channel text, p_send_hour integer,
  p_branch_ids uuid[], p_recipient_ids uuid[]) returns uuid
language plpgsql security definer set search_path='' as $fn$
declare
  a public.profiles%rowtype := branchline_private.report_admin();
  branches uuid[] := coalesce((select array_agg(distinct b order by b) from unnest(p_branch_ids) b where b is not null), '{}');
  recipients uuid[] := coalesce((select array_agg(distinct r order by r) from unnest(p_recipient_ids) r where r is not null), '{}');
  sid uuid;
begin
  if p_kind not in ('daily','weekly','monthly') or p_channel is distinct from 'email' or p_send_hour not between 7 and 20 then
    raise exception using errcode = '22023', message = 'Choose a daily, weekly or monthly cadence, the email channel and a send hour from 07 to 20.';
  end if;
  if cardinality(recipients) not between 1 and 20 then
    raise exception using errcode = '22023', message = 'Choose 1 to 20 recipients.';
  end if;
  if exists (select 1 from unnest(recipients) r where not branchline_private.report_recipient_ok(r, a.dealer_id, branches)) then
    raise exception using errcode = '42501', message = 'Every recipient must be an active manager or administrator with access to all report branches.';
  end if;
  if p_id is null then
    insert into public.management_report_schedules (dealer_id, kind, channel, send_hour, branch_ids, recipient_ids, created_by)
    values (a.dealer_id, p_kind, p_channel, p_send_hour, branches, recipients, a.id) returning id into sid;
  else
    update public.management_report_schedules set kind = p_kind, channel = p_channel, send_hour = p_send_hour, branch_ids = branches,
      recipient_ids = recipients, active = false, approved_by = null, approved_at = null, policy_version = null
    where id = p_id and dealer_id = a.dealer_id returning id into sid;
    if sid is null then raise exception using errcode = 'P0002', message = 'Report schedule not found.'; end if;
    update public.management_report_deliveries set status = 'cancelled', lease_token = null, lease_until = null, finished_at = now(),
      last_error = 'Schedule changed before delivery.'
    where schedule_id = sid and status in ('queued','retry');
  end if;
  return sid;
end $fn$;

create or replace function public.branchline_report_schedule_approve(p_id uuid, p_policy_version text, p_active boolean)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  a public.profiles%rowtype := branchline_private.report_admin();
  s public.management_report_schedules%rowtype;
begin
  select * into s from public.management_report_schedules where id = p_id and dealer_id = a.dealer_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'Report schedule not found.'; end if;
  if not p_active then
    update public.management_report_schedules set active = false where id = s.id;
    update public.management_report_deliveries set status = 'cancelled', finished_at = now(), last_error = 'Schedule paused.'
    where schedule_id = s.id and status in ('queued','retry');
    return jsonb_build_object('id', s.id, 'active', false);
  end if;
  if nullif(btrim(p_policy_version), '') is null or p_policy_version ilike 'draft%' then
    raise exception using errcode = '22023', message = 'Enter the approved reporting policy version.';
  end if;
  if exists (select 1 from unnest(s.recipient_ids) r where not branchline_private.report_recipient_ok(r, s.dealer_id, s.branch_ids)) then
    raise exception using errcode = '42501', message = 'A recipient no longer has access to every report branch.';
  end if;
  update public.management_report_schedules set active = true, approved_by = a.id, approved_at = now(), policy_version = btrim(p_policy_version)
  where id = s.id;
  return jsonb_build_object('id', s.id, 'active', true);
end $fn$;

-- Previous fully elapsed period for the Manila calendar date.
create or replace function branchline_private.report_completed_period(p_kind text, p_today date, out period_from date, out period_to date)
language sql immutable as $fn$
  select case p_kind when 'daily' then p_today - 1
                     when 'weekly' then p_today - extract(isodow from p_today)::int - 6
                     else (date_trunc('month', p_today::timestamp) - interval '1 month')::date end,
         case p_kind when 'daily' then p_today - 1
                     when 'weekly' then p_today - extract(isodow from p_today)::int
                     else (date_trunc('month', p_today::timestamp) - interval '1 day')::date end
$fn$;

-- Server-only. Idempotent: hourly cron may call it repeatedly; the unique key prevents duplicate deliveries.
create or replace function public.branchline_report_enqueue_due(p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  sw branchline_private.management_report_switch%rowtype;
  local_ts timestamp := p_now at time zone 'Asia/Manila';
  queued integer;
begin
  select * into sw from branchline_private.management_report_switch where id;
  if not coalesce(sw.enabled, false) then return jsonb_build_object('enabled', false, 'queued', 0); end if;
  with due as (
    select s.*, p.period_from, p.period_to from public.management_report_schedules s
    cross join lateral branchline_private.report_completed_period(s.kind, local_ts::date) p
    where s.active and s.approved_by is not null and s.send_hour <= extract(hour from local_ts)
      and p.period_to < local_ts::date
  ), ins as (
    insert into public.management_report_deliveries (schedule_id, dealer_id, kind, period_from, period_to, recipient_id, channel, next_attempt_at)
    select d.id, d.dealer_id, d.kind, d.period_from, d.period_to, r, d.channel, p_now from due d cross join unnest(d.recipient_ids) r
    on conflict (schedule_id, period_from, period_to, recipient_id) do nothing returning 1
  ) select count(*) into queued from ins;
  return jsonb_build_object('enabled', true, 'queued', queued);
end $fn$;

-- Server-only. Leases due deliveries; SKIP LOCKED plus lease expiry prevents overlapping workers from double-sending.
create or replace function public.branchline_report_claim(p_limit integer default 10, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  sw branchline_private.management_report_switch%rowtype;
  d record;
  s public.management_report_schedules%rowtype;
  token uuid;
  result jsonb := '[]';
begin
  select * into sw from branchline_private.management_report_switch where id;
  if not coalesce(sw.enabled, false) then return result; end if;
  for d in select * from public.management_report_deliveries
      where (status in ('queued','retry') and next_attempt_at <= p_now) or (status = 'sending' and lease_until < p_now)
      order by next_attempt_at, id limit least(greatest(coalesce(p_limit, 10), 1), 50) for update skip locked loop
    select * into s from public.management_report_schedules where id = d.schedule_id;
    if not s.active or s.approved_by is null then
      update public.management_report_deliveries set status = 'cancelled', lease_token = null, lease_until = null, finished_at = p_now,
        last_error = 'Schedule is not active and approved.' where id = d.id;
      continue;
    end if;
    if not branchline_private.report_recipient_ok(d.recipient_id, d.dealer_id, s.branch_ids) then
      update public.management_report_deliveries set status = 'skipped_access', lease_token = null, lease_until = null, finished_at = p_now,
        last_error = 'Recipient no longer has access to every report branch.' where id = d.id;
      continue;
    end if;
    if d.status = 'sending' and d.attempts >= 5 then
      update public.management_report_deliveries set status = 'failed', lease_token = null, lease_until = null, finished_at = p_now,
        last_error = 'Delivery lease expired after the final attempt.' where id = d.id;
      continue;
    end if;
    token := gen_random_uuid();
    update public.management_report_deliveries set status = 'sending', attempts = attempts + 1, lease_token = token,
      lease_until = p_now + interval '15 minutes' where id = d.id;
    result := result || jsonb_build_array(jsonb_build_object('id', d.id, 'lease', token, 'kind', d.kind, 'from', d.period_from, 'to', d.period_to,
      'dealerId', d.dealer_id, 'recipientId', d.recipient_id, 'channel', d.channel, 'branchIds', to_jsonb(s.branch_ids),
      'attempt', d.attempts + 1, 'liveSend', sw.live_send and d.channel = any(sw.approved_channels),
      'mode', case when sw.live_send and d.channel = any(sw.approved_channels) then 'live' when sw.test_send then 'test' else 'dry_run' end));
  end loop;
  return result;
end $fn$;

-- Server-only. A stale or foreign lease is rejected so a slow worker cannot overwrite a newer attempt.
create or replace function public.branchline_report_complete(p_id uuid, p_lease uuid, p_outcome text, p_payload_sha256 text,
  p_error text, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path='' as $fn$
declare
  d public.management_report_deliveries%rowtype;
  sw branchline_private.management_report_switch%rowtype;
  next_status text;
begin
  select * into d from public.management_report_deliveries where id = p_id for update;
  if not found or d.status <> 'sending' or d.lease_token is distinct from p_lease then
    raise exception using errcode = '40001', message = 'Delivery lease is no longer held.';
  end if;
  select * into sw from branchline_private.management_report_switch where id;
  if p_outcome = 'sent' and not (sw.live_send and d.channel = any(sw.approved_channels)) then
    raise exception using errcode = '42501', message = 'Live report delivery is not enabled for this channel.';
  end if;
  if p_outcome = 'test_sent' and not sw.test_send then
    raise exception using errcode = '42501', message = 'Test-inbox delivery is not enabled.';
  end if;
  if p_outcome in ('sent','test_sent','dry_run') then
    if p_payload_sha256 is null or p_payload_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = '22023', message = 'A report checksum is required.';
    end if;
    update public.management_report_deliveries set status = p_outcome, payload_sha256 = p_payload_sha256, last_error = null,
      lease_token = null, lease_until = null, finished_at = p_now where id = d.id;
    return jsonb_build_object('status', p_outcome);
  elsif p_outcome = 'failed' then
    next_status := case when d.attempts >= 5 then 'failed' else 'retry' end;
    update public.management_report_deliveries set status = next_status, lease_token = null, lease_until = null,
      last_error = left(coalesce(nullif(btrim(p_error), ''), 'Delivery failed.'), 300),
      next_attempt_at = p_now + least(interval '5 minutes' * power(2, d.attempts - 1), interval '6 hours'),
      finished_at = case when next_status = 'failed' then p_now end
    where id = d.id;
    return jsonb_build_object('status', next_status, 'attempts', d.attempts);
  end if;
  raise exception using errcode = '22023', message = 'Unsupported delivery outcome.';
end $fn$;

-- Administrators see their dealer's delivery history; managers see only deliveries addressed to them.
create or replace function public.branchline_report_delivery_log(p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare me public.profiles%rowtype;
begin
  select * into me from public.profiles where id = auth.uid();
  if not found or not coalesce(me.active, false) or me.role not in ('manager','district_manager','admin') then
    raise exception using errcode = '42501', message = 'Manager access is required for report delivery history.';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'from', d.period_from, 'to', d.period_to,
      'recipientId', d.recipient_id, 'channel', d.channel, 'status', d.status, 'attempts', d.attempts, 'lastError', d.last_error,
      'nextAttemptAt', case when d.status in ('queued','retry') then d.next_attempt_at end, 'finishedAt', d.finished_at) order by d.created_at desc, d.id)
    from (select * from public.management_report_deliveries x where x.dealer_id = me.dealer_id
            and (me.role = 'admin' or x.recipient_id = me.id)
          order by x.created_at desc, x.id limit least(greatest(coalesce(p_limit, 50), 1), 200)) d), '[]');
end $fn$;

revoke all on function branchline_private.report_recipient_ok(uuid, uuid, uuid[]), branchline_private.report_admin(),
  branchline_private.report_completed_period(text, date) from public, anon, authenticated;
revoke all on function public.branchline_report_schedule_save(uuid, text, text, integer, uuid[], uuid[]),
  public.branchline_report_schedule_approve(uuid, text, boolean), public.branchline_report_enqueue_due(timestamptz),
  public.branchline_report_claim(integer, timestamptz), public.branchline_report_complete(uuid, uuid, text, text, text, timestamptz),
  public.branchline_report_delivery_log(integer) from public, anon, authenticated;
grant execute on function public.branchline_report_schedule_save(uuid, text, text, integer, uuid[], uuid[]),
  public.branchline_report_schedule_approve(uuid, text, boolean), public.branchline_report_delivery_log(integer) to authenticated;
grant execute on function public.branchline_report_enqueue_due(timestamptz), public.branchline_report_claim(integer, timestamptz),
  public.branchline_report_complete(uuid, uuid, text, text, text, timestamptz) to service_role;
