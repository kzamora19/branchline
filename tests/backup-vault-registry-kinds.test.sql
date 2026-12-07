-- Disposable PostgreSQL only. Proves database-only captures are labelled and
-- cannot hide a missing or old full recovery set.
\set ON_ERROR_STOP on
create extension if not exists pgcrypto;
create schema backup_vault;
create table backup_vault.recovery_sets(
  id uuid primary key default gen_random_uuid(), source_group text not null,
  capture_started_at timestamptz not null, capture_finished_at timestamptz not null,
  manifest_object text not null, manifest_sha256 text not null, ciphertext_bytes bigint not null,
  chunk_count int not null, storage_objects int not null, verification text not null, verified_at timestamptz);
insert into backup_vault.recovery_sets(source_group,capture_started_at,capture_finished_at,manifest_object,manifest_sha256,ciphertext_bytes,chunk_count,storage_objects,verification,verified_at)
values ('sales',now()-interval '10 days',now()-interval '10 days','m1',repeat('a',64),10,1,3,'restore_verified',now()-interval '9 days');

\ir ../scripts/backup-vault-registry-kinds.sql
\ir ../scripts/backup-vault-registry-kinds.sql

do $$
begin
  if (select capture_kind from backup_vault.recovery_sets where manifest_object = 'm1') <> 'full' then
    raise exception 'existing recovery set was not classified as full';
  end if;
  begin
    insert into backup_vault.recovery_sets(source_group,capture_started_at,capture_finished_at,manifest_object,manifest_sha256,ciphertext_bytes,chunk_count,storage_objects,verification,verified_at,capture_kind)
    values ('sales',now(),now(),'bad',repeat('b',64),1,1,0,'checksum_verified',now(),'partial');
    raise exception 'invalid capture kind accepted';
  exception when check_violation then null;
  end;

  insert into backup_vault.recovery_sets(source_group,capture_started_at,capture_finished_at,manifest_object,manifest_sha256,ciphertext_bytes,chunk_count,storage_objects,verification,verified_at,capture_kind)
  values ('sales',now()-interval '1 hour',now()-interval '1 hour','m2',repeat('c',64),5,1,0,'checksum_verified',now(),'database'),
         ('ptg',now()-interval '1 hour',now()-interval '1 hour','m3',repeat('d',64),5,1,0,'checksum_verified',now(),'database');

  if (select status from backup_vault.recovery_health where source_group = 'sales') <> 'FULL_SET_STALE' then
    raise exception 'fresh database-only set hid an old full set';
  end if;
  if (select status from backup_vault.recovery_health where source_group = 'ptg') <> 'NO_FULL_BACKUP' then
    raise exception 'database-only set counted as a full recovery set';
  end if;
  if (select status from backup_vault.recovery_health where source_group = 'flyer') <> 'NO_BACKUP' then
    raise exception 'missing source not reported';
  end if;

  update backup_vault.recovery_sets
  set capture_started_at = now()-interval '2 days', capture_finished_at = now()-interval '2 days'
  where manifest_object = 'm1';
  if (select status from backup_vault.recovery_health where source_group = 'sales') <> 'VERIFIED_WITHIN_POLICY' then
    raise exception 'recent full and database sets with restore proof not healthy';
  end if;

  update backup_vault.recovery_sets
  set capture_started_at = now()-interval '3 days', capture_finished_at = now()-interval '3 days'
  where manifest_object = 'm2';
  update backup_vault.recovery_sets
  set capture_started_at = now()-interval '3 days', capture_finished_at = now()-interval '3 days'
  where manifest_object = 'm1';
  if (select status from backup_vault.recovery_health where source_group = 'sales') <> 'STALE' then
    raise exception 'missed daily capture not reported';
  end if;
end $$;

\ir ../scripts/backup-vault-retention.sql
\ir ../scripts/backup-vault-retention.sql

do $$
begin
  if exists (select 1 from backup_vault.recovery_sets where base_manifest_sha256 is not null) then
    raise exception 'Legacy bases were guessed';
  end if;
  update backup_vault.recovery_sets set base_manifest_sha256 = repeat('a',64) where manifest_object = 'm2';
  begin
    update backup_vault.recovery_sets set base_manifest_sha256 = 'not-a-hash' where manifest_object = 'm2';
    raise exception 'Malformed base hash accepted';
  exception when check_violation then null;
  end;
  begin
    update backup_vault.recovery_sets set base_manifest_sha256 = repeat('a',64) where manifest_object = 'm1';
    raise exception 'Full set accepted an incremental dependency';
  exception when check_violation then null;
  end;
end $$;

select 'BACKUP_VAULT_REGISTRY_KINDS_PASS';
