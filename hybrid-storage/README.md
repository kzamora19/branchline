# Branchline Hybrid File Registry — isolated candidate

**Not deployable.** This additive registry is the first shared backend component for Branchline, Sales Tracker, MegaFrame, MegaFlyer, MegaPost, Data Desk and Workspace. It does not replace any existing data store or authorization route.

## Staging only
Apply `staging-registry.sql` then `staging-registry-indexes.sql` to the existing isolated integration project, not a production project or the backup vault. Run `staging-registry-check.sql`. It verifies six RLS-enabled tables, no direct frontend/service-role grants, checksum constraints, scope-specific deduplication, idempotency uniqueness, rejection of cross-scope version references and exclusion of encrypted system backup files. Synthetic inserts roll back within a subtransaction. A PASS is database-constraint evidence only, not authenticated application acceptance.

The schema is intentionally unavailable to all public API roles until a trusted gateway is implemented. Do not expose it via PostgREST or grant a general-purpose service-role bypass. No legacy references, data payloads, or backup settings are changed.

## Gateway and application integration contract
- Verify a fresh user session via the existing app's authoritative authentication gateway and current role/branch permissions. Different projects can use different user IDs: derive authority realm, subject, and branch on the server. Never accept a client's role, branch, scope ID, arbitrary file ID, or Drive parent as authorization.
- Scope the registry by application and authority realm with owner/branch/company scope. Apply existing per-resource policies; do not widen visibility merely because two users have a branch in common. Bind every operation and page cursor to its verified scope.
- Give the gateway a dedicated least-privilege database credential and a separate Drive OAuth client with only operational folder access. Use pinned operational root IDs and a distinct staging identity/root. Never use the recovery vault credential or root.
- Reserve an idempotency key and payload hash atomically before uploads. Replays with the same payload return the committed result; changed payloads with the same key fail. Use reserved Drive IDs and reconcile uncertain outcomes rather than blindly retrying create.
- Compute SHA-256 during upload, read back content independently and verify the digest, size, parent, and private permissions. Only then commit a version linked to the verified object. Serialize writes to a logical file and compare expected revision. Do not mark an operation committed until metadata and audit event are committed together.
- Content-addressed deduplication is scoped by realm/application and exact visibility. Do not reuse across ACL boundaries. Never physically remove a referenced object. Soft-delete and retain versions; cleanup is a separate controlled process after verified backups, retention and authorization checks.
- Use resumable uploads for large files and exponential backoff with jitter and a retry budget for quota/transient responses. Avoid putting credentials, raw provider errors, file contents, personal names or sensitive paths into logs.
- Paginate metadata, lazy-load assets, enforce quotas and size ceilings, produce authorized thumbnails, and make caches private and user/scope/version aware. Never put confidential content in a shared service-worker cache.
- Preserve existing client save/restore flows and fallback readers. Use shadow-copy plus dual-read, integrity checks, and carefully gated new-write routing; application references should migrate without losing historical version or owner information. Imported sources stay in their original binary format.
- Keep protected studio **editor release bundles** in their existing authenticated delivery path until a separately tested deployment-artifact delivery design exists. Keep operational storage and encrypted system backups completely separate.

## Gateway candidate (not deployed)
- Apply `staging-operations.sql` after the original staging registry and indexes. Run `staging-operations-check.sql` plus the original registry check. All synthetic rows roll back. The private routines reserve durable object IDs, lock metadata by scope, reject conflicting revisions, commit the result and audit together, and preserve every version on soft-delete/restore. Existing API roles retain zero access.
- `drive-provider.mjs` is a server-only, owner-only My Drive provider with multipart and resumable upload, bounded readback, retry and integrity checks, verified private permissions, pinned folder constraints, and backup ancestor rejection. The current candidate imposes a 64 MB per-file memory limit. Resumable upload works in synthetic tests; live credentials, streaming larger objects and worker-level automatic retry scheduling are pending.
- `pg-registry.mjs` provides parameterized SQL calls for a dedicated private connection. No connection credential, runtime deployment, or grants have been configured. `file-gateway.mjs` is disabled by default and expects a trusted, current app-specific authorization callback and folder map; no application routes have been mounted. It cannot authorize any frontend without integration.
- Run `node --test hybrid-storage/*.test.mjs` for the policy, provider and gateway synthetic regressions. These are not live authenticated Drive or application acceptance results.

- `studio-owner-authority.mjs` is an internal candidate binding for MegaFrame/MegaFlyer: after the existing PTG server consumes its one-use P-256 proof, it rechecks the same actor, role, branch, membership, session version, expiration and revocation before publishing references or returning bytes. It preserves the owner-only encrypted-project input contract (ciphertext envelope format; the existing client still performs encryption). It is not wired into or deployed with the PTG proof gateway; old version mappings and the legacy read fallback remain mandatory. Current authorized studio actions are list/read/write only, not new deletion privileges.

## Release gates (still mandatory)
1. Verify exact deployed source revisions and reconcile pending application changes; no branch based solely on an outdated default branch.
2. Extend the existing MegaFrame Drive pilot using a dedicated operational credential and pinned private folder structure; confirm owner and scope through secure authorization.
3. Implement trusted gateway, idempotent operation state machine, version transactions, permissions checks, storage usage, safe errors, and provider adapter. Add negative and concurrency tests and failure-recovery coverage.
4. Integrate all seven application surfaces behind disabled-by-default flags; baseline latency, file volume, and API calls; preserve offline local projects and prior readers.
5. Copy eligible sources without deleting originals; track manifest and verify each object. Audit missing client-local projects separately. Preserve attribution, versions, references and import receipts.
6. Test authenticated staging roles, two independent branches, anonymous/expired/revoked sessions, duplicate uploads, tampered contents, failed writes and retries. Confirm no confidential Drive sharing and no ability to reach backup archives.
7. Verify fresh database and operational-file backups, restore both in isolated staging with exact content checks, and rehearse rollback after new writes. Never roll back by restoring an older production database.
8. Deploy only when every gate passes. No production deletion until a proposed minimum 60-day retention interval has elapsed after verified migration, current recovery copies have been tested, and the owner confirms cleanup.

No account IDs, credentials, file locators, actual protected data, or production inventory are committed here. Operational data and recovery evidence stay private.
