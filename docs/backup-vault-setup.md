# Branchline Backup Vault — private runner setup (schedule registered 2026-12-05)

> **Update, December 22, 2026:** The signed-in-only 01:00 task did not run while the computer was asleep; a manually started task completed and verified all four database sets, and Center Drive status was refreshed. Windows wake timers were disabled for both AC and battery; they are now enabled on the active Acer power plan. This setting permits other applications' wake timers too and may use battery power; actual wake from sleep and execution while signed in still need an observed scheduled test. The prior AC and battery wake-timer values were both disabled. After reviewing the December 21 provider usage snapshots and a non-provisional measured preview, the runner's per-organization backup-only guard was activated at 3,000,000,000 bytes per organization over its trailing window. Next full and database guard previews passed, and the Center's egress metadata was refreshed. This does not change Supabase quotas or spend caps; provider usage includes activity and failed transfers that backup logs do not. Keep monitoring the provider's actual usage. To revert the wake setting, disable wake timers for AC and battery on the same power plan. The earlier combined guard can be restored only with the runner idle and its mutex held, by preserving and moving the organization policy sidecar out of its active path; verify the guard and Center status afterward. No existing backup files or recovery keys are changed by these settings.

The recovered December 18 payloads were compared read-only with production on December 22: migration version lists matched for all four projects; Storage object identities, sizes and MIME types matched, as did bucket visibility, size limits and allowed MIME types. All retrieved source files for the 27 deployed Edge Functions matched captured files after line-ending normalization, including shared modules. These checks do not restore migration history, all Storage metadata, functions or secrets, and do not execute the functions. The December 21 database/Auth/Storage-file restore reports remain the direct restore evidence. The task owner's next scheduled wake remains the gate for confirming automatic operation.

> **Current status, December 21, 2026:** The private runner is configured for direct Google Drive capture and Center reporting. The December 21 scheduled database run verified all four projects and the Center received fresh Drive and egress status. The separate Supabase Vault source records below are historical and should not be used alone to judge current Drive captures. Google Drive storage capacity, legacy Vault storage capacity, and production-organization egress are separate measures. The active guard still uses its existing combined 30-day backup budget; no organization-specific policy has been activated. Drive-only pruning remains disabled. The four December 21 rehearsal reports passed `DATABASE_AUTH_STORAGE_MATCH` and match the exact December 18 Drive full sets. Captured migration versions and Edge Function names and versions match current production inventories; captured Storage object identities, sizes and MIME types also match. These comparisons do not mean migration history, additional Storage metadata, Edge Functions or project secrets were restored. The Drive ledger has not yet been safely synchronized to record those rehearsal results. Older sections below describe the state at the dates stated and are retained as historical evidence.

## Provisioned destination

Dedicated Free-plan Backup Vault project ebzyhdmramgrinmoimna, Singapore.
Private bucket `branchline-recovery`, MIME application/octet-stream, 40 MiB bucket file limit. RLS on storage.objects and backup_vault.recovery_sets; no ordinary-user policies or grants. Register records checksum verification separately from restore verification. Production sources were queried read-only; staging and source data were not modified.

## Runner

Runner source: scripts/backup-vault-crypto.mjs, scripts/backup-vault-transport.mjs, and scripts/backup-vault-run.mjs. The Windows-only local launcher is scripts/backup-vault-private-runner.ps1. Copy only reviewed source to an owner-controlled private runner; never add production credentials to the public Branchline repositories or PR workflows. No private key, plaintext backup, business records, logs of command arguments, or backup artifacts belong in GitHub. The candidate CI is synthetic only. Runner disabled by default; no automatic schedule is active.

Use Node 22, reviewed Supabase CLI 3.5.0, Docker, PostgreSQL client at least as recent as all sources, and tar. Check versions and CLI help. Use an encrypted local volume with restricted filesystem permissions for work and output directories. Do not run on a shared computer. Keep the runner patched and only permit the owner/authorized backup operator. Prefer a private local machine with scheduled task initially; a separate protected private GitHub repository or runner may be evaluated after end-to-end validation. Do not run this production job on pull requests.

On Windows, the local launcher adds the runner's `bin`, PostgreSQL 17 tools, Docker CLI, and Windows system tools to PATH for that PowerShell process only; unattended startup verifies that the Docker engine responds before loading credentials. A future Task Scheduler action can call this fixed-path launcher, which reconstructs its child PATH without relying on VS Code. It refuses to prompt for credentials unless `C:` reports 100% encrypted and Protection On, requires an explicit capture-window approval, reads the scoped Supabase access tokens, database URLs, and Storage keys with hidden local prompts, and clears process environment values on exit. Database passwords are removed from PostgreSQL URLs passed to child commands and supplied through the child process environment instead. Only the matching source token is passed to read-only config/function CLI calls, never to database, archive, or transport child processes. Credentials are not persisted by the launcher and it does not modify the machine-wide PATH.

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
- BRANCHLINE_SOURCE_SALES_DB_URL, BRANCHLINE_SOURCE_SALES_STORAGE_KEY, and BRANCHLINE_SOURCE_SALES_ACCESS_TOKEN
- BRANCHLINE_SOURCE_PTG_DB_URL, BRANCHLINE_SOURCE_PTG_STORAGE_KEY, and BRANCHLINE_SOURCE_PTG_ACCESS_TOKEN
- BRANCHLINE_SOURCE_MEGAFRAME_DB_URL, BRANCHLINE_SOURCE_MEGAFRAME_STORAGE_KEY, and BRANCHLINE_SOURCE_MEGAFRAME_ACCESS_TOKEN
- BRANCHLINE_SOURCE_FLYER_DB_URL, BRANCHLINE_SOURCE_FLYER_STORAGE_KEY, and BRANCHLINE_SOURCE_FLYER_ACCESS_TOKEN

Create each source's personal access token in the Supabase account that can access that project. Use **Project** access and enable only the required config and Edge Function read permissions. If two intended sources share an organization, one token scoped to exactly those two projects can be entered at both prompts. Otherwise use separate tokens; do not broaden to organization-wide or legacy account-wide access. Do not select staging or the Backup Vault in a source token. The destination requires no personal access token. An inherited `SUPABASE_ACCESS_TOKEN` is not a fallback for a missing source token.

Database connection strings must be direct or session pooler on port 5432 matching exact project refs; TLS is required. Use verify-full with a trusted CA when available. Source credentials can read sensitive data and server-only keys have broad privileges; limit access to the dedicated runner. Do not reuse credentials for other tasks. Configure BRANCHLINE_BACKUP_ENABLE=OWNER_APPROVED_PRIVATE_RUNNER only after independent review and synthetic checks. Do not place private values in chat.

## Initial capture and verification

Run one source first, e.g. `node scripts/backup-vault-run.mjs sales`. Then run remaining sources individually, or `node scripts/backup-vault-run.mjs all` for a complete four-source capture. Stop on failure. This tool performs Supabase CLI roles/schema/data exports, a separate `pg_dump --data-only --schema=auth` for Auth records excluded by the CLI-managed-schema filter, a managed auth/storage schema reference, migration history where present, remote config pull (including non-secret Auth settings), deployed Edge Function inventory and source download, exact storage-object inventory and bytes, per-file SHA-256 manifests, archive compression, chunked AES-256-GCM encryption with a random per-set key wrapped by RSA-OAEP SHA-256, immutable upload and read-back verification. The CLI masks secret values; capture those separately from their authorized source. The token is passed only to the project config and Edge Function read commands, not to database, archive, or transport tools. It records checksum verification only after all chunks and the manifest have been verified. Source storage inventory must match before/after. It cannot guarantee atomic cross-service snapshots; pre-release backup must be captured during a reviewed quiescent window with schema changes and uploads paused, plus reconciliation. Auth data and managed-schema references require a compatible isolated restore review; never execute the managed schema reference as a migration. Actual restore also requires storage object recovery via the Storage API, masked function/Auth secret values and any Vault encryption root, plus browser-only draft protection. Never restore over live data. See https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore and https://supabase.com/docs/guides/platform/backups.

The runner has a conservative 700,000,000-byte vault cap and 32 MiB plaintext chunks; uploaded encrypted chunks remain under bucket limit. It has no restore path, and deletion happens only through the retention pass described under Scheduling. Free organization usage includes staging and may grow. Failed uploads may leave incomplete ciphertext; keep them out of valid restore sets, review separately and remove only with explicit confirmation. Do not overwrite previous backup objects. A checksum-verified set is not a restore-verified set; do not declare disaster recovery ready before actual isolated restoration and project/transaction checks.

## Scheduling (registered 2026-12-05)

- **Capture kinds.** `node scripts/backup-vault-run.mjs <scope> full|database`. `full` (default) contains database, Auth, configuration, deployed functions and actual Storage files, and writes a per-project baseline (`work\capture-baseline-<group>.json`: table fingerprints, Storage inventory, manifest checksum, recovery key). `database` contains everything except unchanged data, using that baseline:
  - **Unchanged tables are skipped.** Every readable application table gets a fingerprint (row count plus order-independent sums of per-row MD5 halves, version 2). Tables whose fingerprint equals the baseline are excluded from `data.sql` and listed in `capture.json` with the base set's manifest checksum. Fingerprints are re-checked after the dump; a skipped table that changed fails the capture (the unattended runner retries). Auth, roles, schema and configuration are always exported in full. Skipping starts only after a full set has written a version-2 baseline under the current recovery key.
  - **Storage is incremental.** Only objects that are new or changed since the base full set are downloaded; the rest restore from that set. Without a usable baseline, a database set records the Storage inventory only.
  - Database-only sets require `scripts/backup-vault-registry-kinds.sql` in the Backup Vault first. `backup_vault.recovery_health` never lets a recent database set hide a missing (`NO_FULL_BACKUP`) or older-than-8-days (`FULL_SET_STALE`) full set.
- **Enrollment.** `scripts/backup-vault-unattended.ps1 -Mode Enroll` (BitLocker gate first) checks the staged public key against the approved fingerprint, asks once for `SCHEDULED_CAPTURE_APPROVED`, and prompts for four source tokens and the database URL/Storage key pair for each of the five projects. Values are protected with Windows DPAPI for the current account in `secrets\` (inheritance removed; owner, SYSTEM and Administrators only). Optional `CENTER_REPORTING_APPROVED` turns on Management Center reporting. Enrollment does not start a capture or register scheduled tasks.
- **Unattended runs.** `-Mode Scheduled -Kind auto` runs daily at 01:00 Asia/Manila: a full set on Sunday, database sets Monday–Saturday. Each run:
  - holds a global mutex; a second run exits 3 and logs event 1200;
  - re-checks BitLocker;
  - passes the egress guard;
  - loads secrets only into its own process;
  - captures one project at a time;
  - retries transient failures after 5 and 15 minutes without repeating projects that already succeeded.

  Key, credential, BitLocker, capacity and egress-guard failures are not retried. Results go to `logs\last-run.json` and `logs\measurements.jsonl` (metadata only).
- The runner requires the local Docker engine. Rancher Desktop is now configured with `autoStart=true` and `startInBackground=true`; Docker API version 29.9.2 responded after configuration. The scheduled task remains signed-in-only: a missed run while signed out starts at the next sign-in.
- **Failure alerts.** Events go to the Windows Application log (source `BranchlineBackupVault`):

  | Events | Meaning |
  |---|---|
  | 1000–1004 | progress and success |
  | 1100–1107 | failures and warnings |
  | 1200 | overlap |

  Run failures, BitLocker blocks, runner stops, egress-guard refusals, Center, retention and plan warnings (1100, 1102–1107) also open a non-blocking, topmost "Branchline Backup Vault needs attention" dialog in the signed-in session. When Center reporting is enabled, failures also go to the Management Center as failure codes. Toast notifications are not used because Windows drops them for unregistered PowerShell app IDs. Self-test runs never show dialogs.
- **Backup Now and pre-release.** With reporting enabled, `-Mode ProcessRequests` runs every 15 minutes, claims at most one request and captures a full set for all four projects. `-Mode PreRelease` (Administrator, before any release) captures a full set of all four projects and protects it from retention for 30 days (`BRANCHLINE_BACKUP_PROTECT_DAYS`).
- **Egress model and guard.** Source egress is counted as database export bytes, deployed function-source bytes, and downloaded Storage bytes; vault egress as the read-back. The function-source measure includes files captured by the Supabase CLI or the Management API fallback, so the Sales export fallback is included in both measured usage and the next-run estimate. The budget is 60% of the 5 GB free-plan monthly egress (3,221,225,472 bytes), because the projects' organisation membership could not be read with scoped tokens and they are treated as one pool. Before every capture, `backup-vault-schedule-plan.mjs guard` sums the trailing 30 days of verified captures plus an upper-bound estimate of the next run. A database run is never estimated below the latest full export. If the total exceeds the budget, the run is skipped with `EGRESS_GUARD` (event 1106, exit 4) and the latest verified copies are kept. No billing month can therefore exceed the budget by more than one estimate error.
- **Plan and retention.** `backup-vault-schedule-plan.mjs logs\measurements.jsonl` projects vault use and monthly egress, with 50% growth headroom, from 26 daily and 6 full runs per month. It picks the most protective retention that fits 80% of the vault cap and always protects the latest two verified full sets.
  - Until a representative daily set exists (one taken at least 20 hours after its base full set), the plan is **provisional**: the egress projection is a warning, and the guard enforces the budget.
  - The plan is recomputed after every run (event 1004, or 1107 when it no longer fits).
  - Candidate runner: automatic Vault and Drive pruning requires a successful capture, a freshly recomputed, approved, non-provisional plan, and successful Drive sync with no checksum-mismatched local sets skipped. A rejected plan never authorizes pruning via an older saved plan. Drive sync can still copy verified archives when pruning is disabled. If Drive retention or status fails, the runner also skips Vault pruning. Each set is uploaded to Drive once; a set that Drive retention removed is never uploaded again, even though its local and Vault copies remain. When an upload would exceed the Drive budget (`DRIVE_CAPACITY_GUARD`) and pruning is authorized, the runner applies Drive retention once and retries the upload; if Drive is still full, Vault pruning stays disabled for that run.
  - Storage split: Google Drive is primary and holds the retention history (14 daily, 8 weekly, 12 monthly, latest 3) within 80% of its 10 GiB budget. The Supabase Vault is secondary and the recovery registry. When the measured sizes no longer fit a longer Vault window, it keeps only the latest two full sets and one day of database sets. Each run syncs to Drive before Vault retention. A Vault set is removed only while the Drive ledger lists a checksum-verified, non-removed copy of the exact manifest. A missing or unreadable ledger removes nothing. With sizes measured on 2026-12-07, the projected Vault use is 505,472,316 of 560,000,000 bytes, and projected Drive use is 2,947,802,526 of 8,589,934,592 bytes.
  - Apply `scripts/backup-vault-retention.sql` in the Backup Vault before enabling candidate database captures. New database sets require an active verified full baseline and pin its exact manifest hash in the registry and Drive ledger. Retention on each storage service requires a current-key restore-verified full set for the project and keeps each exact base until its database dependents are gone. If a legacy or missing dependency cannot be resolved, that database set and the project's full sets are kept for review. Vault retirement records remain in the registry.
  - Retention never removes a protected pre-release set, the latest verified copies, the latest restore-verified set, or the base full set of any retained database set.
  - Sets under a retired recovery key are pruned only after a current-key restore has been verified.
- **Monthly restore verification** is owner-attended on the first of each month, because the decryption key stays offline (USB). Use `backup-vault-restore-local.ps1` on a full set and mark the set `restore_verified`. The Management Center reports `RESTORE_REHEARSAL_DUE` after 31 days. Restoring a database set onto its base full set (skipped tables and unchanged Storage taken from the base) is not yet automated; restore the latest full set, then replay the database set's `data.sql`, `auth-data.sql` and changed Storage objects manually.
- **Registration.** `scripts/backup-vault-register-schedule.ps1 -Mode Plan` prints the plan and changes nothing. `-Mode Register` (Administrator PowerShell, BitLocker ready, enrolled, plan acceptable) creates the event source and the `\Branchline\` tasks with highest privileges. The task settings are IgnoreNew, start when available, wake to run, and a six-hour limit.
  - With a stored password, the tasks also run while you are signed out.
  - `-SignedInOnly` registers an Interactive logon with no password. Runs continue while VS Code and Branchline are closed and the screen is locked; a run missed while you were signed out starts at the next sign-in.

Synthetic evidence (no credentials, no production):
- `-Mode SelfTest` passes in the private runner. It covers BitLocker parsing, the DPAPI round trip and ACL, the overlap mutex across processes, per-project retry and backoff, non-retryable failures, status files and Center reports. A mutation that removes one retry fails it.
- `register-schedule -Mode SyntheticProbe` registered a temporary task that ran the self-test through Task Scheduler from the private runner path, then removed it. Result: 0, IgnoreNew, StartWhenAvailable, WakeToRun. It last passed on 2026-12-05.
- `tests/backup-vault.test.mjs` and `tests/backup-vault-restore-local.test.mjs` pass 25/25. They cover the planner, guard, table skip, retention and delete.

**Production evidence (2026-12-05).** The full and database sets captured at 09:05–09:19 were all verified on the first attempt. The first Register was refused because the non-provisional plan projected 4.31 GB of source egress; the provisional plan and egress guard above were then added.
- `-Mode Register -SignedInOnly` registered `\Branchline\Branchline Backup Vault`: Interactive, Highest, next run 2026-12-06 01:00.
- A Task Scheduler-started unattended run passed the guard (746,340,759 bytes used in the trailing 30 days) and captured all four database sets, each verified on attempt 1. The task result was 0, at 09:41–09:48.
- The run then recomputed the plan and applied retention: it removed the eight 3 December sets under the retired key, and vault use fell from 262,098,400 to 199,275,022 bytes. A read-only Vault check confirmed that their objects are gone, their registry rows are retired, 20 current-key sets remain, and all four projects are `VERIFIED_WITHIN_POLICY`.
- Holding the runner mutex made a real `-Mode Scheduled` run exit 3 (event 1200).
- A non-elevated run was blocked by the BitLocker gate (event 1103, exit 2) before any credential or production access, and opened the alert dialog.
- A later pre-release invocation initially stopped before capture because Rancher Desktop was closed. Docker was started, its background auto-start was enabled, and the retry then completed successfully.

Measured unattended database sets:

| Source | Export bytes | Archive bytes | Seconds |
|---|---|---|---|
| Sales | 103,160,703 | 15,381,230 | 127 |
| PTG | 21,389,782 | 3,512,809 | 87 |
| MegaFrame | 12,770,419 | 8,974,155 | 87 |
| Flyer | 317,877 | 79,056 | 114 |

These sets skipped no tables, because the existing baselines predate fingerprint version 2. The Sunday 2026-12-06 full set writes version-2 baselines and finished at 09:16 Philippine time. The planner requires a database set at least 20 hours after its base full set; Monday's scheduled 01:00 run is only 15 hours 44 minutes later and is not representative. If the schedule remains at 01:00, the first scheduled qualifying daily set is Tuesday 2026-12-08 01:00. The plan remains provisional until then.

**Pre-release capture (2026-12-05, 19:32–19:40 Philippine time).** After the owner confirmed C: was 100% encrypted with Protection On, the private runner captured a protected full set for each source. All four passed read-back checksum verification on attempt 1. The egress guard allowed the run: 1,033,619,602 bytes used in the trailing 30 days plus an estimated 185,961,503 bytes for this capture, below the 3,221,225,472-byte guard budget. The runner's pre-release protection is 30 days. Retention kept all 24 sets and removed none; current Vault use is 262,203,831 bytes.

| Source | Database export bytes | Storage downloaded (objects) | Archive bytes | Seconds |
|---|---:|---:|---:|---:|
| Sales | 103,187,085 | 0 (0) | 15,385,497 | 130 |
| PTG | 21,409,371 | 4,376,326 (51) | 7,503,065 | 119 |
| MegaFrame | 12,770,419 | 32,187,153 (4) | 32,661,334 | 106 |
| Flyer | 317,877 | 11,760,948 (45) | 7,375,359 | 112 |

The schedule plan still reports a provisional monthly source-egress projection of 7,230,460,386 bytes against the 3,221,225,472-byte budget. The egress guard remains active and will refuse captures that could exceed the budget; this means daily capture coverage is not yet proven within the free-plan budget. Monday's scheduled 01:00 set is too soon after Sunday's full set to be representative. If the schedule remains unchanged, reassess after the qualifying daily set on 2026-12-08 01:00 Philippine time. Do not raise the budget or enable a paid service to work around the guard.

**Dec 5 isolated restore verification (2026-12-05, 20:00–20:04 Philippine time).** Each protected pre-release full set was restored into its own fresh local Supabase stack on dedicated ports. All stacks were stopped after verification; no hosted project, existing dev stack or staging environment was used. All application and Auth COPY tables matched row counts and SHA-256 fingerprints, application sequences and declared safeguards matched, and each set passed `DATABASE_AUTH_STORAGE_MATCH`. Restore apply also read back the actual Storage files and verified their SHA-256 values. The exact full-set registry records are now marked `restore_verified`; the read-only recovery-health report returns `VERIFIED_WITHIN_POLICY` for all four sources.

| Source | Application tables | Auth tables / users | Rows compared | Sequences | Storage buckets / objects / bytes | Verified at (PHT) |
|---|---:|---:|---:|---:|---:|---|
| Sales | 97 | 26 / 24 | 306,902 | 2 | 0 / 0 / 0 | 20:00 |
| PTG | 41 | 26 / 10 | 53,317 | 4 | 1 / 51 / 4,376,326 | 20:01 |
| MegaFrame | 3 | 26 / 1 | 33 | 0 | 1 / 4 / 32,187,153 | 20:02 |
| Flyer | 10 | 26 / 1 | 76 | 1 | 4 / 45 / 11,760,948 | 20:04 |

This proves database/Auth/Storage recovery for these captured sets, not hosted project settings, deployed Edge Functions, private editor packages, old-client compatibility, or application-level rollback behavior. Those remain separate release gates; production deployment remains HOLD.

**Scheduled weekly full capture (2026-12-06, 09:06–09:16 Philippine time).** The unattended Sunday run completed with exit 0. All four encrypted sets passed Vault read-back checksum verification on the first attempt. The egress guard allowed the run with 1,219,724,133 bytes used in the trailing 30 days plus an estimated 186,009,179 bytes for this capture, below the 3,221,225,472-byte guard budget. Actual Storage files were captured for PTG, MegaFrame and Flyer; Sales had no Storage objects. Retention kept all 28 sets and removed none; current Vault use is 325,136,071 bytes.

| Source | Database export bytes | Storage downloaded (objects) | Archive bytes | Manifest SHA-256 |
|---|---:|---:|---:|---|
| Sales | 103,199,786 | 0 (0) | 15,388,509 | `602f46456d4988486ca56a0bd1eb688ae35573b2dec95fde008af05b1c127c9a` |
| PTG | 21,411,805 | 4,376,326 (51) | 7,503,541 | `aa47612a4b4eebfc5aa9a613c7d4cc1254da95c04ac90af9e37a5eb1c1dcf852` |
| MegaFrame | 12,770,419 | 32,187,153 (4) | 32,661,335 | `aaca9817f716e7e2e5733a7a404f0704ec118a8b56e049c2129ce347a83e4246` |
| Flyer | 317,877 | 11,760,948 (45) | 7,375,301 | `bba728882f37b5908bf808ef7ee4580c295b50f169f297d936061f5d7c07b885` |

The schedule task is Ready, its last result is 0, and the next run is 2026-12-07 01:00 Philippine time. The plan remains provisional: its monthly source-egress projection is 7,230,596,601 bytes against the 3,221,225,472-byte budget. Monday's scheduled set is less than 20 hours after Sunday's full capture and will not end the provisional period; with the schedule unchanged, reassess after the Tuesday 2026-12-08 01:00 set. The guard remains active and may skip a run. These new Sunday sets passed checksum verification but have not been independently restored; the isolated restore results above apply to the Dec 5 protected sets.

**Latest pre-release capture (2026-12-07, 10:28–10:37 Philippine time).** The registered private runner completed a full pre-release capture; all four sources passed checksum verification on attempt 1. This newer full capture resets the representative-daily measurement window.

| Source | Database export bytes | Storage downloaded bytes | Ciphertext bytes |
|---|---:|---:|---:|
| Sales | 107,719,973 | 0 | 15,670,804 |
| PTG | 22,215,929 | 4,376,326 | 7,677,504 |
| MegaFrame | 12,770,876 | 40,268,312 | 38,603,079 |
| Flyer | 318,330 | 13,433,502 | 8,314,959 |

The registered task last succeeded at 2026-12-07 01:00 and is next scheduled for 2026-12-08 01:00 Philippine time. That run will be less than 20 hours after the latest full-set base and cannot end the provisional period; the first qualifying scheduled daily capture is 2026-12-09 01:00 if the task remains unchanged. Running the candidate planner on the current measurements projects 505,472,316 Vault bytes of 560,000,000 and 2,947,802,526 Drive bytes of 8,589,934,592, but monthly source egress is still provisionally estimated at 7,369,810,698 bytes against the 3,221,225,472-byte guard budget.

At the current full-set size, the existing cadence (26 database runs plus six full runs including one pre-release run) fits the source budget only if a database run across all four sources measures no more than 36,097,244 bytes before the 50% growth allowance. This includes database and function exports and the Storage change allowance. If the representative run exceeds that threshold, use its measured sizes to evaluate a lower frequency; do not raise or bypass the guard.

All four latest full sets were uploaded to Drive and marked restore-verified against their exact manifests at 11:17 Philippine time. Drive usage was 681,362,388 of 10,737,418,240 bytes across 51 active sets; the latest sync and retention pass removed nothing.

The registered task still runs the previously installed private-runner revision. It has Drive sync support, but its run order applies Vault retention before Drive sync; the uncommitted candidate reverses that order and is not installed. Do not rely on the candidate's exact-base and sync-before-retention safeguards until the private runner is updated. No Vault schema was applied, no runner/task was changed, and no existing backup was pruned during this validation.

## Offline restore preflight (not a restore)

`scripts/backup-vault-restore-offline.ps1` is a local-only first-stage preflight. Run it on the offline restore host with a copy of the `scripts` dependencies, the encrypted full set, the checksum handoff, and the offline private key. It checks BitLocker on the output volume, prompts for the private-key passphrase locally, decrypts only to a new restricted folder, rejects unsafe archive entries, and verifies captured SQL, project-admin and Storage file hashes. It makes no network requests and does not connect to Supabase.

Example (paths only; the passphrase is entered at the local hidden prompt):

    .\scripts\backup-vault-restore-offline.ps1 -Source sales -EncryptedSetDirectory "E:\offline\encrypted-output" -ChecksumHandoff "E:\offline\branchline-manifest-checksums.json" -PrivateKeyFile "E:\offline\recovery-private.pem" -OutputDirectory "E:\offline\restore-preflight-sales"

This preflight does **not** import SQL/Auth data, recreate Storage buckets, upload Storage objects, or prove application transaction recovery. Do not treat `RESTORE_PREFLIGHT_PASS` as restore verification. The local Supabase apply and key-free verifier are required before a set can be marked `restore_verified`. That status proves database/Auth/Storage recovery only; application compatibility and transaction-preservation checks remain separate requirements before cutover.

## Local Supabase restore apply

`scripts/backup-vault-restore-local.ps1` is the second, local-only stage. It can run on the same physical Windows PC in a separate fresh local Supabase workdir/stack; do not use or stop an existing development or hosted project. The encrypted full-set copy, checksum handoff and offline private key are needed locally. The output must be on a BitLocker volume reporting 100% encrypted and Protection On. The launcher checks the local stack and tools, restricts the new output directory ACL, requires an explicit local confirmation, and prompts for the private-key passphrase without echoing it. It rejects linked workdirs and non-loopback API/database endpoints; configure unused local ports if another stack occupies the defaults. The restore process uses only those local endpoints and does not deploy or write to a hosted project.

Example (paths only; the passphrase and confirmation are entered locally):

    .\scripts\backup-vault-restore-local.ps1 -Source sales -EncryptedOutputRoot "E:\offline\encrypted-output" -ChecksumHandoff "E:\offline\branchline-manifest-checksums.json" -PrivateKeyFile "E:\offline\recovery-private.pem" -OutputDirectory "E:\offline\restore-apply-sales" -SupabaseWorkdir "E:\restore\branchline"

Several sources can be restored in one sitting with one confirmation and one passphrase entry. Give `-OutputRoot` and `-SupabaseRoot`; each source uses `<OutputRoot>\restore-output-<source>` and `<SupabaseRoot>\<source>`. The launcher starts each disposable stack in turn, checks that it is fresh, restores, runs the key-free verifier, then stops the stack (keeping its volume) before the next source. Docker must be available. A failed source does not stop the others; the closing table lists each result, and the launcher fails unless all are verified.

    .\scripts\backup-vault-restore-local.ps1 -Source ptg,megaframe,flyer -EncryptedOutputRoot "E:\offline\encrypted-output" -ChecksumHandoff "E:\offline\branchline-manifest-checksums.json" -PrivateKeyFile "E:\offline\recovery-private.pem" -OutputRoot "E:\offline" -SupabaseRoot "E:\restore"

The apply requires a fresh disposable local database, imports the captured roles/schema/data/Auth SQL, recreates Storage buckets, uploads actual Storage files without upsert, reads each file back and verifies its SHA-256, then checks inventory counts. The Supabase main data dump can include managed schemas: local import copies omit Auth and Storage COPY blocks and their sequence resets from the main data file, import Auth records only from the dedicated Auth export, and retain the target's Auth migration history. Original captured SQL stays unchanged. Use a separate fresh local Supabase workdir/stack for each source; never reuse a target after data has been applied. A failure may leave partial data in that disposable stack; discard and recreate it before retrying. Migration history, project settings/functions and Storage object metadata are deliberately not applied. The generated report keeps `restoreVerified:false` and flags application comparisons as required. Then run the key-free verifier against the same output directory and stack:

    node .\scripts\backup-vault-restore-verify.mjs "E:\offline\restore-apply-sales" "E:\restore\branchline" "<supabase.exe>" "<psql.exe>"

It writes `restore-verification.json` with per-table results. Every application and Auth COPY table must match the decrypted payload by row count and by a SHA-256 over its sorted COPY text rows, using UTC and ISO dates. Application sequences must match `last_value`/`is_called`, and Storage bucket/object counts must match the capture. Every table, policy, trigger, function, constraint, index and row-level-security flag declared in `schema.sql` must exist in the restored catalog. A pass sets `databaseRestoreVerified:true` with status `DATABASE_AUTH_STORAGE_MATCH`; any difference exits non-zero with `RESTORE_MISMATCH`. Production deployment remains HOLD, staging untouched, and Center reporting disabled. The schedule was registered later, on 2026-12-05 (see Scheduling).

## Current state

On 2026-12-03, the private runner completed both a full and a database-only capture for each of the four production sources. All eight sets were encrypted, uploaded, read back and checksum-verified before registry insertion. A separate read-only Vault check found eight verified registry records and sixteen matching objects (one ciphertext chunk and one manifest per set). The full capture inventories included actual Storage files where present; exact measurements and manifest checksums remain in the private runner's metadata-only logs.

On 2026-12-04, Sales production ciphertext passed offline preflight. The first SQL apply then failed because the main data dump and dedicated Auth export overlapped. After correcting import separation, the disposable Sales stack was recreated and the original SQL hashes reverified before retrying from the already-decrypted payload. Local apply passed with 24 Auth users and zero Storage buckets/objects in this capture. The committed verifier (`scripts/backup-vault-restore-verify.mjs`) then found `DATABASE_AUTH_STORAGE_MATCH`. All 97 application tables and 26 Auth tables (123 total, 306,653 rows, including 24 Auth users) match the decrypted, manifest-checked payload by row count and sorted-row SHA-256. Both application sequences match. All declared safeguards are present in the three application schemas: 97 tables, 87 policies, 23 triggers, 155 functions, 240 constraints, 52 indexes and 97 row-level-security flags. All 23 triggers are enabled, and no constraint is left unvalidated. An earlier comparison falsely flagged mismatches because Windows `psql` ends rows with CRLF; the verifier now normalises this, and its tests cover it. Migration history, project settings, Edge Functions and Storage object metadata are not restored by design. The focused preflight, local-apply and verifier tests pass 11/11.

**Recovery key rotation and all-four restore (2026-12-04).** The passphrase for the 3 December key could not be recovered, so those eight sets cannot be decrypted (they remain in the Vault). The old key files were kept as `*-retired-20261203`, not deleted. A new key was created (public fingerprint `8a47332fd31b68e4b06bc01181d85b09dfe99ccfe4d30a3b95c69ebaa8a99e60`), and the saved passphrase was proven against the new key before the public key was staged. The pin in `runner.json` was updated. All four projects were re-captured under the new key: four full sets and four database-only sets, each `checksum_verified` after Vault read-back on the first attempt. The launcher now checks the passphrase before starting anything (3 attempts) and restores several sources in one sitting. Uploads use each file's recorded MIME type, falling back to byte signatures or the extension, so bucket MIME policies stay enforced; earlier uploads always used `application/octet-stream` and were rejected. New captures record `mimetype`. All four restores then passed `DATABASE_AUTH_STORAGE_MATCH`, with no table, sequence or safeguard missing or mismatched:

| Source | Tables (app + Auth) | Rows | Auth users | Sequences | Storage buckets / files / bytes (SHA-256 read-back) |
|---|---|---|---|---|---|
| Sales | 97 + 26 | 306,664 | 24 | 2/2 | 0 / 0 / 0 |
| PTG | 41 + 26 | 52,869 | 10 | 4/4 | 1 / 51 / 4,376,326 |
| MegaFrame | 3 + 26 | 33 | 1 | 0/0 | 1 / 4 / 32,187,153 |
| Flyer | 10 + 26 | 76 | 1 | 1/1 | 4 / 45 / 11,760,948 |

The MegaFrame and Flyer editor-release buckets (the protected editor packages) restored byte-for-byte against their captured SHA-256 values. Decrypted payloads and restored local volumes were removed after verification; the JSON reports remain in each `restore-output-<source>` directory.

The initial Sales ports (64320–64330) fell inside a Windows TCP port exclusion range; check `netsh int ipv4 show excludedportrange protocol=tcp` before choosing ports. The disposable restore stacks now use Sales 55320–55330, PTG 56120–56130, MegaFrame 56220–56230 and Flyer 56320–56330. The launcher runs a key-free `--check-target` freshness check before any prompt and saves failure reasons to `restore-error.json` in the output directory. A failed-attempt error file may coexist with a later successful apply report after a controlled fresh-stack retry; consult the reports' timestamps. The existing PTG development stack was left untouched. The schedule planner, run on 4 December against all eight measurements, rejected the cadence on its conservative egress budget. The schedule was registered on 5 December, after the egress guard was added (see Scheduling). Backup Management Center reporting remains disabled, no paid subscription was added, and production deployment remains HOLD. Staging and source data were not modified.

## Completed restore rehearsal and current health

[CI run 46879935810](https://github.com/kzamora19/branchline/actions/runs/46879935810) passed 9/9 tests. The new disposable PostgreSQL 17 test performed an actual synthetic SQL dump, public-key encrypted chunked archive, mocked private storage upload/download, trusted manifest verification, decryption, SQL restore into a second disposable database, and exact customer/sale/inventory/project row comparison. This validates the encryption/restore round trip, not the full Supabase CLI export or hosted storage API against the production projects. The download code refuses path traversal, oversized/tampered files and untrusted manifests; deletes only a newly created incomplete local download directory.

Owner-only `scripts/backup-vault-health.sql` was verified against the actual Backup Vault project. A read-only post-capture check found eight checksum-verified registry entries (four full and four database-only) and sixteen corresponding Vault objects. This is not restore verification; the health report is not yet a live Branchline UI integration or notification job.

## Remaining owner-side recovery and operations gates

No database passwords, server-only Storage credentials, or recovery keys have been exposed in chat or GitHub. Do not use public workflows to transfer production data. Keep the private key offline and use a separate isolated restore environment; never restore to production or staging. All four projects have production captures restored in isolation (4 December, `DATABASE_AUTH_STORAGE_MATCH`) and an unattended daily schedule with a 30-day egress guard and retention. Remaining:
- the first representative daily set (Wednesday 2026-12-09 at 01:00 Philippine time, if the schedule remains unchanged) to measure daily egress and end the provisional plan;
- review/apply the candidate Vault registry schema and update the private runner so future runs use exact-base tracking and sync-before-retention safeguards;
- owner-attended monthly restore verification (next due 2027-01-01);
- automated database-set overlay restore;
- masked Edge Function and Auth secret values, which must be kept from their authorized source.

Keep Backup Management Center writes disabled until explicitly authorized. Production deployment remains HOLD.

## Google Drive primary encrypted storage

The private runner can mirror already-encrypted, checksum-verified sets to the enrolled Google Drive remote. The remote uses the `drive.file` scope, an encrypted rclone configuration protected by Windows DPAPI, and a 10 GiB budget. Drive receives ciphertext only; the private recovery key remains offline. Supabase Backup Vault remains the secondary ciphertext copy and recovery registry.

- `backup-vault-drive.mjs sync` skips manifest checksums already in its local ledger, uploads immutable copies with retries, and checks the copied bytes. It refuses an upload that would exceed the Drive budget.
- `status` reports total Drive usage, budget, the latest captured/uploaded set per project, and the most recent Drive restore-verification date. It does not expose file paths, manifest hashes, tokens or keys.
- Retention uses 14 daily, 8 weekly, 12 monthly and 3 latest protected sets; it does not prune before usage exceeds 80% of budget and will not prune a project's Drive sets until a Drive copy has passed an isolated restore.
- `fetch` downloads one set to a new empty local folder, verifies every file's SHA-256, then creates the checksum handoff used by the existing isolated restore tools. A checksum/preflight pass alone is not a restore verification.
- An optional Backup Management Center Drive report contains only capacity, capture timestamps, encrypted byte counts, restore-verification timestamps and allowlisted failure step/codes. Center reporting remains disabled until owner-authorized; local Drive status and logs remain available.

## Backup Management Center (candidate, not deployed)

`supabase/backup-management-center.sql` is a metadata-only control plane for the Sales Tracker project. It stores source status, run history (outcome, sizes, durations, allowlisted failure codes), Supabase Vault capacity, Drive capacity/latest-set/restore metadata, retention, schedule and Backup Now requests. It never stores credentials, keys, object paths or backup contents.

- `branchline_backup_center()` and `branchline_request_backup_now(kind, reason)` are callable only by an active `admin` profile who is also enrolled in `branchline_private.backup_center_operators`. The table starts empty; the owner adds their own user id at deployment. Only one request can be pending or claimed; requests are rate limited and blocked while a run is active.
- `branchline_private.backup_runner_claim()`, `backup_runner_report(jsonb)` and `backup_runner_drive_status(jsonb)` are owner/service_role only and are called by the private runner, never the browser. Completed runs cannot be modified; Drive failure reporting accepts only an allowlisted step and code.
- Sales Tracker � People & access � **Backups** (admins only) shows per-project health, last verified capture and restore, next run, capacity, retention, failures and the Back Up Now form. It publishes a coarse `data-bl-health-backup` signal (`verified`/`partial`/`unavailable`/`restricted`) that the persistent shell shows in System Health. The shell still never reads credentials.
- Reporting from the runner to the Sales Tracker project is a production write and stays disabled until it is explicitly authorized.

Synthetic evidence: `supabase/tests/backup-management-center.test.sql` passed on a disposable PostgreSQL 17.12 database with the install run twice; `tests/backup-center.test.cjs` passed 3/3. Neither is deployed.

## Drive-only cutover candidate (December 18, 2026)

New captures may bypass Supabase Vault Storage entirely after the owner has installed the reviewed runner code and opted in locally. Existing Supabase and Drive backup files, recovery keys, folder pin, ledger, scheduled tasks and production data are not migrated or deleted. The existing Drive enrollment and remote ledger are mandatory. The runner checks the remote index, uploads ciphertext directly, reads all uploaded bytes back with rclone check --download, publishes the recovery index and verifies that index before reporting success. A database-only capture requires a compatible full baseline present in Drive.

After all candidate CI checks pass, use the reviewed worktree's backup-vault-install-upgrade.ps1 as the enrolled task owner in elevated PowerShell. It includes backup-vault-run.mjs in the guarded file upgrade, saves the old code and preserves task registration. With both tasks idle, put the literal text google-drive in backup-destination.txt beside the existing runner.json. Do not create a new Drive folder, ledger, key or credential. First run a full capture (Backup Now), verify all four Drive receipts and perform isolated restore validation using the offline private key. In this mode the default Drive budget is 80,000,000,000 bytes (80 GB), subject to actual account quota. The source egress guard remains active. Automated pruning of both destinations is deliberately disabled until the direct capture and restore acceptance gates pass; no deletion is part of this cutover.

If a ledger publication is interrupted, preserve the .direct-pending file and all ciphertext; reconcile local and remote indices before another capture. Do not delete the pending file or overwrite the remote ledger blindly. If rollback is necessary, remove the opt-in sidecar while both tasks are idle and restore the exact previously installed scripts from the installer rollback folder; existing direct Drive sets remain available for restore. Revalidate the baseline before legacy differential capture; a fresh full legacy capture would be necessary if the current baseline references a Drive-only set. The legacy Supabase registry and source status remain historical evidence rather than being falsely updated by Drive-only captures; the Drive status section reports the new destination. Do not declare this cutover complete until verified uploads and an isolated restore have actually succeeded on the private runner.
