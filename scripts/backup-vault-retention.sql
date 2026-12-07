-- Owner-only Backup Vault registry change for retention. Run once in the Backup
-- Vault SQL editor (or through the private runner) after
-- scripts/backup-vault-registry-kinds.sql. Idempotent.
--  recipient_key_sha256  SPKI SHA-256 of the recovery public key that encrypted
--                        the set. Sets under a retired key never count as
--                        protected copies.
--  retired_at/reason     set by scripts/backup-vault-retention.mjs after the
--                        set's vault objects are deleted. History rows remain.
--  protected_until       pre-release sets are kept until this time regardless
--                        of the daily/weekly/monthly windows.
--  base_manifest_sha256  exact full-set dependency for new database captures;
--                        null on legacy captures means the dependency is unknown.
alter table backup_vault.recovery_sets
  add column if not exists recipient_key_sha256 text,
  add column if not exists retired_at timestamptz,
  add column if not exists retire_reason text,
  add column if not exists protected_until timestamptz,
  add column if not exists base_manifest_sha256 text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'backup_vault.recovery_sets'::regclass and conname = 'recovery_sets_base_manifest_check') then
    alter table backup_vault.recovery_sets add constraint recovery_sets_base_manifest_check
      check (base_manifest_sha256 is null or (capture_kind = 'database' and base_manifest_sha256 ~ '^[a-f0-9]{64}$'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'backup_vault.recovery_sets'::regclass and conname = 'recovery_sets_recipient_key_check') then
    alter table backup_vault.recovery_sets add constraint recovery_sets_recipient_key_check
      check (recipient_key_sha256 is null or recipient_key_sha256 ~ '^[a-f0-9]{64}$');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'backup_vault.recovery_sets'::regclass and conname = 'recovery_sets_retire_check') then
    alter table backup_vault.recovery_sets add constraint recovery_sets_retire_check
      check ((retired_at is null and retire_reason is null)
          or (retired_at is not null and retire_reason in ('retention', 'retired_recovery_key')));
  end if;
end $$;

create or replace view backup_vault.recovery_health with (security_invoker = true) as
with expected(source_group) as (values ('sales'),('ptg'),('megaframe'),('flyer')),
verified as (
  select * from backup_vault.recovery_sets
  where verification in ('checksum_verified','restore_verified') and retired_at is null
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
