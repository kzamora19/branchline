-- Owner-only Backup Vault registry change. Run once in the Backup Vault SQL
-- editor before the first scheduled database-only capture. Existing rows are
-- complete recovery sets and become capture_kind = 'full'.
alter table backup_vault.recovery_sets
  add column if not exists capture_kind text not null default 'full';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'backup_vault.recovery_sets'::regclass
      and conname = 'recovery_sets_capture_kind_check'
  ) then
    alter table backup_vault.recovery_sets
      add constraint recovery_sets_capture_kind_check check (capture_kind in ('full', 'database'));
  end if;
end $$;

create index if not exists recovery_sets_group_kind_finished_idx
  on backup_vault.recovery_sets (source_group, capture_kind, capture_finished_at desc);

-- Status per source group. A recent database-only set never hides an old or
-- missing full set (Storage files live only in full sets).
create or replace view backup_vault.recovery_health with (security_invoker = true) as
with expected(source_group) as (values ('sales'),('ptg'),('megaframe'),('flyer')),
verified as (
  select * from backup_vault.recovery_sets
  where verification in ('checksum_verified','restore_verified')
), latest as (
  select source_group, max(capture_finished_at) as last_capture_at,
         max(capture_finished_at) filter (where capture_kind = 'full') as last_full_capture_at
  from verified group by source_group
), restored as (
  select source_group, max(verified_at) as last_restore_verified_at
  from backup_vault.recovery_sets where verification = 'restore_verified'
  group by source_group
)
select e.source_group,
  l.last_capture_at as last_checksum_verified_capture,
  l.last_full_capture_at as last_full_checksum_verified_capture,
  r.last_restore_verified_at,
  case when l.last_capture_at is null then 'NO_BACKUP'
       when l.last_full_capture_at is null then 'NO_FULL_BACKUP'
       when l.last_capture_at < now() - interval '48 hours' then 'STALE'
       when l.last_full_capture_at < now() - interval '8 days' then 'FULL_SET_STALE'
       when r.last_restore_verified_at is null then 'RESTORE_NOT_VERIFIED'
       when r.last_restore_verified_at < now() - interval '31 days' then 'RESTORE_REHEARSAL_DUE'
       else 'VERIFIED_WITHIN_POLICY' end as status
from expected e
left join latest l using (source_group)
left join restored r using (source_group);

revoke all on backup_vault.recovery_health from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on backup_vault.recovery_health from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on backup_vault.recovery_health from authenticated;
  end if;
end $$;