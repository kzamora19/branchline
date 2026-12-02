# Rollback baseline for Branchline 2026.12.02.2 — HOLD

## Verified source recovery set

All four refs below were created from the exact observed production source and compared against the recorded SHA; each comparison returned identical. These are source preservation refs, not proof of a backup of a deployed private artifact. Never move or delete these refs. Pin the full SHA even if a ref later changes.

| Repository | Production branch | Baseline SHA | Source manifest sequence |
|---|---|---|---:|
| branchline | main | d922d0e8b8eac817c4b27e814ab21830ab0d90aa | 2026120201 |
| first-megasaver-ptg | migration/github-pages | c8374d1347be45ec077066a097e1895bc3c076bd | 2026120102 |
| megaframe-studio | main | 63e70efdf5a701473b610fe0c7b07cdcde2551bc | 2026113002 |
| flyer-studio | main | 0ecc8e9f435995503680ec40d55fa5c6407d33b1 | 2026113002 |

Backup branch in each repository: rollback-baseline-2026120201. No Git tag creation capability was available; branches are mutable, so retain and compare exact SHAs.

The production Branchline source registry updates/index.json still reports older 2026112504/2026112503 module values; individual source manifests above are newer. Verify live endpoints and registry coherence before cutover; do not assume the source registry reflects actual deployed artifacts.

## Backend baseline (read-only)

Four production Supabase projects returned ACTIVE_HEALTHY. PTG ptg-products v40, MegaFrame megaframe-editor-delivery v9 and studio-private-package-issuer v5, MegaFlyer flyer-editor-delivery v12 and studio-private-package-issuer v20 observed active. Function versions are not private package identities. Exact enabled switches, currently served private objects and their full SHA-256 digests remain unverified. Capture these in restricted operational storage, not this public repository. Verify old artifacts remain retrievable before switching any pointer.

## Mandatory pre-release gates

- [x] Verify production source SHAs and preserve all four source refs.
- [ ] Freeze/verify actual hosted manifests, deployed artifacts and their release sources; resolve stale registry values.
- [ ] Obtain secure, recoverable database backups of all four production projects, separately preserve Storage objects (including old protected editor packages), configuration and function source; record timestamps/checksums and prove restore in isolated environment. No customer data, private packages, credentials or database exports in public GitHub, workflow logs or public artifacts. On a plan without downloadable backups use authorized Supabase CLI logical export to encrypted restricted storage.
- [ ] Capture existing private package pointer, full digest and feature switches securely; verify private package and backend version rollback.
- [ ] Verify old clients against exact additive candidate schema, including writes performed by new clients, and reconcile pending receipts before any rollback. Prior disposable database tests are useful evidence, not this exact compatibility/production backup verification.
- [ ] Implement and rehearse guarded rollback preparation, with per-module or full release selection, explicit expected current heads, monotonically increasing sequence, candidate-only restore commits and no production push in rehearsal. Review/test generated rollback trees. Production publish remains a separate explicit authorization.
- [ ] Authorize coordinated deployment only after all pre-release gates pass.

## Recovery procedure (not executed)

1. Pause affected write flows if transaction correctness is at risk. Preserve new sales, stock movements, receipts, saved projects and post-cutover changes; reconcile uncertain writes before replay.
2. Select the compatible baseline set above. Restore old source trees as new forward commits based on the current production heads, not force resets. For selective UI rollback review dependency compatibility; PTG/Data Desk/MegaPost share one repo, and Workspace/Sales Tracker share one repo.
3. Advance release sequence above every currently published affected module (e.g. 2026120203 only if greater than all live sequences). Reconcile all cache/version markers and central registry; use and review existing stamp tooling, never publish the lower baseline sequence verbatim.
4. Restore compatible previously verified protected package pointers and backend controllers/configuration as needed without exposing private objects or weakening authorization. Leave additive data-bearing schema and receipt tables intact; disable incompatible new features. Never automatically restore an old database snapshot over live transactions.
5. Validate candidate restore on isolated fixtures: authorized BM/admin/PS/AE behavior, cross-branch denial, sales and returns, receipt replay, PTG prices, project recovery, protected delivery, six-app switch persistence, desktop/mobile, registry and cache refresh. Require explicit separate production rollback authorization, then publish through normal workflows, verify live and record outcome.
6. Database restore is last resort for verified corruption only, with separate incident authorization, preservation of all subsequent records and tested reconciliation. It is not the normal UI rollback path.

## Current disposition

HOLD. No production deployment, database modification, private upload, switch change or destructive operation performed. Backup export/restore, protected artifact verification and one-click production rollback automation are not available as verified completed actions in this session. P&L remains deferred. Do not represent this runbook or source refs as full rollback readiness.

## Post-release data preservation — additional mandatory gate, December 2

Rollback means a **forward application release with the prior compatible interface**, not restoration of a pre-release database snapshot. Keep the live database, storage, Auth accounts, encryption scopes/keys, receipts, audit histories, and all committed records. Do not clear browser IndexedDB/localStorage, unregister existing app installations, or delete draft vaults as a rollback step. If the old editor cannot read a new project format, preserve its authoritative cloud/local copy and keep the compatible newer editor available for that project rather than converting or overwriting it destructively.

### Verified isolated evidence

- [Branchline run 46854603272](https://github.com/kzamora19/branchline/actions/runs/46854603272): both PostgreSQL 16 and 17 passed the new post-upgrade client cutback regression plus existing dump/restore and receipt tests. New-writer-created synthetic invoice, customer name/city/barangay, line items, allocations, inventory snapshot, serials, sale/inventory/import receipts stayed intact after the old authenticated writer recorded a distinct invoice. The expected separate stock deduction occurred exactly once. See `supabase/tests/official-client-cutback-preserves-data.test.sql`. The synthetic test write is rolled back. This checks the existing writer API and fixture data, not a complete old browser or hosted production schema.
- [PTG validation PR #106](https://github.com/kzamora19/first-megasaver-ptg/pull/106), [isolated Studio cutback run 46854764769](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46854764769): added pinned old vault and reconstructed editor checks against a new editor's saved cloud project. The isolated private builds passed; full Auth and browser recovery status is not yet verified. The test is limited to representative projects; it does not prove live private artifact identity or all document features. No private bundle is published.
- The MegaPost project/template API dispatch and payload limits are identical in the pinned pre-release and candidate source. Prior candidate Auth tests covered cross-session retrieval and stale revision rejection; full old-client rendering of candidate-created MegaPost designs remains unverified. MegaFrame vault source is identical; MegaFlyer retains its envelope format but adds ordered operations. These source observations are not a substitute for the old-client browser test.

### Fail-closed operational rules

1. Freeze writes only where necessary during switch; wait for in-flight saves/uploads and identify any uncertain responses. Reconcile each incomplete receipt/import plan against the live database; no blind retries. The old client calls existing RPCs directly and can bypass new idempotency guards, so do not resume unrestricted old-client writes merely because the isolated distinct-invoice test passed. Preserve the candidate write-safety path in a rollback-compatible UI build, or keep affected writes paused until compatibility and safe replay are verified. No automatic destructive migrations, drop/truncate, snapshot restore, or reverse of data-bearing migrations.
2. Before cutback, securely preserve a fresh backup of the **current** data (including changes since deployment), current private object versions and all unsynced drafts. Verify backup recoverability and sufficient retention. Database backup alone does not contain actual Storage files. Keep backups private; never commit business records or secrets.
3. Compare pre-/post-switch evidence in authorized restricted operations tooling: invoice and line identities, customer fields, returns, serials and inventory movements, saved project identity/revision and content digest, receipts and audit records, scoped by branch and relevant cutover window. Retain exact record fingerprints securely; reconcile differences and intentional concurrent writes. Counts alone are not sufficient.
4. Reopen a representative new-version-created project in each old/compatibility editor using an independent authorized session; verify full content, no silent conversion/overwrite and role isolation. Until exact hosted artifacts, representative new features and client-only draft survival are tested, do not certify all saved projects. If compatibility fails, keep the newer editor or use a read-only/export recovery path.
5. Release remains HOLD until the complete backup/restore, live-artifact preservation, old-client duplicate/replay safety, and project compatibility gates are verified. Production rollback must itself be approved and validated as a new monotonically versioned release. No production actions were taken in this checkpoint.

## December 2 — completed isolated Studio cutback and policy checks

- [PTG run 46854764769](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46854764769) completed successfully. Logs confirm both pinned baseline MegaFrame and MegaFlyer private editor/vault builds opened newer synthetic cloud projects, retained authoritative ciphertext, and passed isolated real Auth, account separation and revoked-session tests. No hosted artifact identity or complete feature equivalence is asserted.
- Initial MegaPost test run 46856062494 failed on a disabled Retrieve button: the new baseline browser context had not listed and selected a cloud project. The test setup was corrected without changing application code. [Retest 46874231104](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46874231104) completed successfully, including both builds, previous editor retrieval, unchanged synthetic cloud record with new-only photo sharpness setting, full candidate browser regression and mobile test. Previous-editor rendering of that new effect is not certified. Source/API and prior isolated real-auth evidence supplement this mocked browser test.
- [Rollback policy CI 46874665714](https://github.com/kzamora19/branchline/actions/runs/46874665714) passed eight tests for `scripts/rollback-preflight.mjs`: scope selection, shared-repository boundaries, expected-head/baseline checks, increasing sequences, missing backup/reconciliation evidence, missing compatibility build, raw legacy writer rejection and read-only fallback blocking. CLI requires a restricted input JSON; it produces only a plan, no branch changes or deployment. Evidence IDs are operator attestations, not independently verified. Even complete input yields REVIEW_ONLY, never authorization.
- These are tests and tooling on the candidate branches only. Full writable rollback compatibility remains unproven: legacy direct writers bypass the new receipt RPCs. A compatible UI rollback retaining protected write paths or enforced write pause and reconciliation is still mandatory. Actual production backup restore proof, private serving artifact preservation, hosted cutover compatibility, and one-click executable rollback remain open. No production changes. HOLD.
