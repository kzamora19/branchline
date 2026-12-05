-- Owner-only read-only status report. Run in Backup Vault SQL editor after
-- scripts/backup-vault-registry-kinds.sql has been applied once.
-- No customer records, storage credentials, object paths or digests.
select source_group, last_checksum_verified_capture, last_full_checksum_verified_capture,
  last_restore_verified_at, status
from backup_vault.recovery_health
order by source_group;