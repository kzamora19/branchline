-- Owner-only read-only status report. Run in Backup Vault SQL editor.
-- No customer records, storage credentials, object paths or digests.
with expected(source_group) as (values ('sales'),('ptg'),('megaframe'),('flyer')),
latest as (
 select distinct on (source_group) source_group,capture_finished_at,verification
 from backup_vault.recovery_sets
 where verification in ('checksum_verified','restore_verified')
 order by source_group,capture_finished_at desc
), restored as (
 select source_group,max(verified_at) as last_restore_verified_at
 from backup_vault.recovery_sets where verification='restore_verified'
 group by source_group
)
select e.source_group,l.capture_finished_at as last_checksum_verified_capture,
 r.last_restore_verified_at,
 case when l.capture_finished_at is null then 'NO_BACKUP'
      when l.capture_finished_at < now()-interval '48 hours' then 'STALE'
      when r.last_restore_verified_at is null then 'RESTORE_NOT_VERIFIED'
      when r.last_restore_verified_at < now()-interval '31 days' then 'RESTORE_REHEARSAL_DUE'
      else 'VERIFIED_WITHIN_POLICY' end as status
from expected e left join latest l using(source_group)
left join restored r using(source_group)
order by e.source_group;
