# Branchline Backup Vault — private runner setup (not enabled)

## Provisioned destination

Dedicated Free-plan Backup Vault project ebzyhdmramgrinmoimna, Singapore.
Private bucket `branchline-recovery`, MIME application/octet-stream, 40 MiB bucket file limit. RLS on storage.objects and backup_vault.recovery_sets; no ordinary-user policies or grants. Register records checksum verification separately from restore verification. Original staging and four production projects untouched.

## Runner

Three source files: scripts/backup-vault-crypto.mjs, scripts/backup-vault-transport.mjs, scripts/backup-vault-run.mjs. Copy only reviewed source to an owner-controlled private runner; never add production credentials to the public Branchline repositories or PR workflows. No private key, plaintext backup, business records, logs of command arguments, or backup artifacts belong in GitHub. The candidate CI is synthetic only. Runner disabled by default; no automatic schedule is active.

Use Node 22, current reviewed Supabase CLI, Docker, PostgreSQL client at least as recent as all sources, and tar. Check versions and CLI help. Use an encrypted local volume with restricted filesystem permissions for work and output directories. Do not run on a shared computer. Keep the runner patched and only permit the owner/authorized backup operator. Prefer a private local machine with scheduled task initially; a separate protected private GitHub repository or runner may be evaluated after end-to-end validation. Do not run this production job on pull requests.

Generate an offline RSA recovery key pair (at least 3072-bit RSA) using a trusted terminal. Keep the private key in a separate protected location, test it and store a second secure offline copy. Only the public key goes to the backup runner; pin SHA-256 of its SPKI DER representation. Example commands in a secure terminal with OpenSSL:

    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -aes-256-cbc -out recovery-private.pem
    openssl pkey -in recovery-private.pem -pubout -out recovery-public.pem
    openssl pkey -pubin -in recovery-public.pem -outform DER | openssl dgst -sha256

Enter the password locally, not into chat. Keep private key off the backup runner. For restoration, Node's privateDecrypt accepts a private KeyObject created from the encrypted PEM and a locally entered passphrase. Store trusted manifest checksums outside the vault with the offline encrypted copies.

Configure these private environment variables directly in the secure runner, not in this document or repository:

- BRANCHLINE_BACKUP_WORK_DIR: dedicated encrypted working directory.
- BRANCHLINE_BACKUP_OUTPUT_DIR: separate local encrypted backup copy directory.
- BRANCHLINE_BACKUP_PUBLIC_KEY_FILE and BRANCHLINE_BACKUP_PUBLIC_KEY_SHA256: public key and approved fingerprint.
- BRANCHLINE_BACKUP_VAULT_DB_URL and BRANCHLINE_BACKUP_VAULT_STORAGE_KEY: destination project session pooler connection and server-only Storage API credential.
- BRANCHLINE_SOURCE_SALES_DB_URL and BRANCHLINE_SOURCE_SALES_STORAGE_KEY
- BRANCHLINE_SOURCE_PTG_DB_URL and BRANCHLINE_SOURCE_PTG_STORAGE_KEY
- BRANCHLINE_SOURCE_MEGAFRAME_DB_URL and BRANCHLINE_SOURCE_MEGAFRAME_STORAGE_KEY
- BRANCHLINE_SOURCE_FLYER_DB_URL and BRANCHLINE_SOURCE_FLYER_STORAGE_KEY

Database connection strings must be direct or session pooler on port 5432 matching exact project refs; TLS is required. Use verify-full with a trusted CA when available. Source credentials can read sensitive data and server-only keys have broad privileges; limit access to the dedicated runner. Do not reuse credentials for other tasks. Configure BRANCHLINE_BACKUP_ENABLE=OWNER_APPROVED_PRIVATE_RUNNER only after independent review and synthetic checks. Do not place private values in chat.

## Initial capture and verification

Run one source first, e.g. `node scripts/backup-vault-run.mjs sales`. Then run remaining sources individually, or `node scripts/backup-vault-run.mjs all` for a complete four-source capture. Stop on failure. This tool performs Supabase CLI roles/schema/data exports, managed auth/storage schema reference, migration history where present, exact storage-object inventory and bytes, archive compression, chunked AES-256-GCM encryption with a random per-set key wrapped by RSA-OAEP SHA-256, immutable upload and read-back verification. It records checksum verification only after all chunks and the manifest have been verified. Source storage inventory must match before/after. It cannot guarantee atomic cross-service snapshots; pre-release backup must be captured during a reviewed quiescent window with schema changes and uploads paused, plus reconciliation. Actual restore requires a compatible isolated database, storage object recovery via the Storage API, managed schema policy review, deployed Edge Function sources/config, secrets and Auth settings (including any Vault encryption root), and browser-only draft protection. Never restore over live data. See https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore and https://supabase.com/docs/guides/platform/backups.

The runner has a conservative 700,000,000-byte vault cap and 32 MiB plaintext chunks; uploaded encrypted chunks remain under bucket limit. It has no automatic deletion or restore path. Free organization usage includes staging and may grow. Failed uploads may leave incomplete ciphertext; keep them out of valid restore sets, review separately and remove only with explicit confirmation. Do not overwrite previous backup objects. Assess actual compressed sizes, source/vault egress, backup time, capacity and retention after first verified run. A checksum-verified set is not a restore-verified set; do not declare disaster recovery ready before actual isolated restoration and project/transaction checks.

## Scheduling (not yet installed)

After real capture and restore verification, configure an owner-controlled scheduled task to invoke the exact reviewed runner from a restricted working directory. Proposed initial time: 01:00 Philippine time, daily only if measured transfer/storage budget permits. Otherwise reduce frequency or use an incremental/retention design. Use a single runner/writer, prevent overlap, record exit status, alert on failure, and never auto-delete the last verified set. Use manual pre-release backup in addition to schedule. Keep backup completion monitoring and restore verification separate. Do not activate production schedules until capacity and recovery proof are recorded.

## Current state

Vault provisioned and verified through metadata. The first five encryption/transport tests passed in CI run 46878378352 using synthetic data and mocked storage. Capture runner CI run 46879073289 passed all seven synthetic tests (including connection pinning and disabled-by-default activation); live exports and real Storage API transfers have not been attempted. No credentials available through current connectors for direct pg_dump/Storage download or upload, no production records transferred, no scheduler activated, no paid subscription. Production release remains HOLD. 
