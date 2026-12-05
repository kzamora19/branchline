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
- [x] Capture a full encrypted set for each of the four production projects; verify Vault read-back checksums and register the sets. Storage object bytes were included where present.
- [x] Restore each set in an isolated environment using the offline recovery key; compare database/Auth data, Storage objects, configuration and functions. Keep all customer data, private packages, credentials and database exports out of public GitHub, workflow logs and public artifacts. (December 4: all four production sets passed `DATABASE_AUTH_STORAGE_MATCH` in disposable local stacks; see `docs/backup-vault-setup.md`.)
- [ ] Capture existing private package pointer, full digest and feature switches securely; verify private package and backend version rollback.
- [ ] Verify old clients against exact additive candidate schema, including writes performed by new clients, and reconcile pending receipts before any rollback. Prior disposable database tests are useful evidence, not this exact compatibility/production backup verification.
- [x] Implement and rehearse guarded rollback preparation, with per-module or full release selection, explicit expected current heads, monotonically increasing sequence, candidate-only restore commits and no production push in rehearsal. Review/test generated rollback trees. Production publish remains a separate explicit authorization. (December 5: rehearsed on the actual candidate release trees; see below.)
- [ ] Authorize coordinated deployment only after all pre-release gates pass.

## Recovery procedure (not executed)

1. Pause affected write flows if transaction correctness is at risk. Preserve new sales, stock movements, receipts, saved projects and post-cutover changes; reconcile uncertain writes before replay.
2. Select the compatible baseline set above. Restore old source trees as new forward commits based on the current production heads, not force resets. For selective UI rollback review dependency compatibility; PTG/Data Desk/MegaPost share one repo, and Workspace/Sales Tracker share one repo.
3. Advance release sequence above every currently published affected module (e.g. 2026120203 only if greater than all live sequences). Reconcile all cache/version markers and central registry; use and review existing stamp tooling, never publish the lower baseline sequence verbatim.
4. Restore compatible previously verified protected package pointers and backend controllers/configuration as needed without exposing private objects or weakening authorization. Leave additive data-bearing schema and receipt tables intact; disable incompatible new features. Never automatically restore an old database snapshot over live transactions.
5. Validate candidate restore on isolated fixtures: authorized BM/admin/PS/AE behavior, cross-branch denial, sales and returns, receipt replay, PTG prices, project recovery, protected delivery, six-app switch persistence, desktop/mobile, registry and cache refresh. Require explicit separate production rollback authorization, then publish through normal workflows, verify live and record outcome.
6. Database restore is last resort for verified corruption only, with separate incident authorization, preservation of all subsequent records and tested reconciliation. It is not the normal UI rollback path.

## Current disposition

HOLD. No production deployment, source database modification, switch change or destructive operation has been performed. Four full and four database-only encrypted backup sets have since been exported read-only, verified and registered in the private Vault. On December 4, Sales production ciphertext passed offline preflight and local database/Auth apply after fixing overlapping managed-schema imports and recreating the disposable target. All 123 imported COPY tables and 306,653 rows, including 24 Auth users, match the captured SQL by counts and sorted-row SHA-256 in `scripts/backup-vault-restore-verify.mjs` (`DATABASE_AUTH_STORAGE_MATCH`). Both sequences and every declared policy, trigger, function, constraint, index and RLS flag are present; all 23 triggers are enabled. This capture has no Storage buckets/objects. Original SQL hashes were reverified before retry. After a recovery-key rotation the same day, all four projects were re-captured, and all four isolated restores passed `DATABASE_AUTH_STORAGE_MATCH`. Sales: 306,664 rows. PTG: 52,869 rows and 51 Storage files. MegaFrame: 33 rows and 4 editor-release files. Flyer: 76 rows and 45 files. Every Storage file was read back with a matching SHA-256; see `docs/backup-vault-setup.md`. The business-cutover comparisons in step 3 below and the configuration and function checks remain open. On December 5 the unattended schedule was registered and an actual unattended run verified all four database sets; retention pruned the retired-key sets (see `docs/backup-vault-setup.md`). The Backup Management Center passes its tests but is not deployed. The forward-rollback rehearsal on actual candidate trees passed (below). P&L remains deferred. Do not represent this runbook or source refs as full rollback readiness.

## December 3 — full and database-only encrypted backup capture

The private runner captured all four production sources during the coordinated quiet window, first as full sets and again as database-only sets. Each encrypted set was uploaded, read back and checksum-verified before registry insertion. A separate read-only Vault query confirmed eight verified registry records and two matching objects per set (ciphertext chunk plus manifest). Actual Storage object bytes were included in the full sets for the source inventories that contained objects. This verifies capture and transport, not decryption, restoration, application compatibility or rollback readiness. No production deployment or staging change occurred.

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

## December 2 — production artifact metadata and forward-commit rehearsal

- Both production Supabase organizations returned plan=free. The four projects therefore cannot be assumed to have automatic daily backups. Supabase's current backup guidance requires manual logical export for Free projects and separate Storage object preservation: https://supabase.com/docs/guides/platform/backups and https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore . Do not enable a paid plan without owner approval. Actual backup download, secure off-site storage and isolated restore are still mandatory. Connected tools do not expose database backup exports, storage object downloads or database connection passwords. No production restore attempted.
- Read-only inspection of current hosted MegaFrame delivery controller v9 and MegaFlyer delivery controller v12 confirmed each contains a literal pinned object path and a full SHA-256 digest. Metadata-only checks on each exact path in storage.objects joined to storage.buckets found exactly one nonempty object and a private bucket. Actual package bytes were not retrieved or hashed independently, and no duplicate private object was uploaded. Keep pointers/digests in restricted operations evidence, not this public repository. Do not delete or overwrite these old packages during cutover.
- All four production branch heads and all four rollback source branches independently compared identical to the original recorded production SHAs.
- `scripts/prepare-forward-rollback.mjs` adds executable local Git commit preparation for selected release groups or all four: requires a separately reviewed compatibility tree with a higher manifest sequence, exact expected local remote-tracking refs, and a complete preflight attestation. It refuses raw baseline commits, changes to protected write/recovery source paths and missing backup or reconciliation evidence. Creates only local Git commit objects with the current release as parent; no branch ref changes, network push, database or storage operations, or deployment authorization. File-level fences conservatively retain Sales Tracker auth-app and import clients, PTG/Data Desk/MegaPost critical paths, Studio recovery vaults and launchers, and all supabase paths. These checks do not prove every possible writable UI compatibility change.
- [Forward-object validation run 46876121217](https://github.com/kzamora19/branchline/actions/runs/46876121217) passed all nine tests (eight existing policy checks plus local Git preparation in four pinned source fixtures). Rehearsal creates synthetic newer source and compatible interface commits, checks preserved backend file and exact tree, tests single group and all groups, verifies unchanged refs, and rejects unsafe backend change, raw baseline, stale refs and missing evidence. These are synthetic compatibility trees, not full actual rollback application builds. Normal production publication still requires reviewed real compatibility builds and separate approval.

### Concrete remaining owner-side access dependency

Use an owner-authorized local terminal or secure Work computer with the Supabase CLI/PostgreSQL tools, database connection credentials entered only in that environment, and a private encrypted backup destination. For each of the four production projects: export roles, schema and data using the current Supabase backup guide; separately export Storage object bytes and preserve Edge Function versions/configuration and Auth settings; verify file checksums, restore into an isolated compatible environment, compare scoped transaction and project evidence. Never commit backup contents or credentials into GitHub, chat or public artifacts. No in-place production restore. No paid service needed merely to export to local storage. The backup proof and real compatibility builds must be recorded before cutover. Do not confuse the tested forward-commit preparation with an executable live one-click deployment mechanism. HOLD.

## December 2 � enforced legacy write pause (candidate, not deployed)

`supabase/official-legacy-write-pause.sql` (included in `official-recovery-install-candidate.sql`) adds a server-side pause for legacy direct writers. Installing it changes nothing: both scopes start unpaused. When an operator pauses a scope, `authenticated`/`anon` writes to `public.sales` and `public.sale_lines` (scope `sales`) or `public.inventory_snapshots` (scope `inventory`) are rejected with SQLSTATE 55P03 if they come from a listed legacy writer RPC or raw table DML. Writes inside the receipt-protected paths (`branchline_save_sale_once`, `branchline_import_inventory_once`, `branchline_import_plan_step`), unrelated RPCs such as returns, and owner/service_role maintenance continue. Every change is audited in `branchline_private.legacy_write_pause_audit`.

Cutback procedure for a client that cannot keep the receipt-protected path:

1. Before publishing the compatibility release, as the database owner: `select branchline_private.set_legacy_write_pause('sales', true, '<release id and reason>');` (and `'inventory'` if inventory imports are affected).
2. Publish the higher-sequence compatibility release. Affected users see a paused-save error; no record is changed or deleted.
3. Reconcile in-flight receipts and import plans. Resume with `set_legacy_write_pause(<scope>, false, '<verified compatible build id>')` only after a compatible build that keeps the receipt path is verified.

Local evidence (portable PostgreSQL 17.12, disposable `central_test`, full CI SQL chain): `supabase/tests/official-legacy-write-pause.test.sql` passed, including repeated install and a `pg_dump`/`pg_restore` round trip. Mutation checks confirmed the test fails when the triggers are removed or the receipt-path exemption is broken. CI runs it in `official-transaction-recovery.yml`. This is synthetic evidence; nothing has been installed on a hosted project. HOLD.
## December 5 — forward-rollback rehearsal on actual candidate release trees

Isolated scratch clones only; no push, no ref change, no hosted service. Each scratch clone simulates the post-release state: production branch = candidate head (`official-improvements-candidate-20261202`, sequence 2026120202 in all four groups).

Compatibility tree rule for 2026120203: interface source changed since the baseline reverts to the baseline. These stay on the candidate:
- protected write and recovery paths, `supabase/`, tests, docs, CI, shared `widgets/` and the update channel;
- coupled modules that the protected writers depend on. Sales `analytics.js` and `management-reports.mjs`: with them reverted, the candidate's signed-return and report tests failed. PTG `app/studios/megapost/editor.tsx`: with it reverted, the protected `page.tsx` failed to typecheck (`Design.photoSharpness`).

Release stamps move to 2026120203: manifest, `data-sequence` and label, every `?v=` cache-buster and the service-worker cache name. Reusing an old cache-buster would let a browser serve its cached legacy `auth-app.js` without the duplicate-write guard. The central registry `updates/index.json` also moves.

Reverted files per group:

| Group | Reverted files |
|---|---|
| Sales | `index.html`, `apps/index.html`, `apps/persistent/index.html`, `apps/persistent/shell.js` |
| PTG | `memo-import-history.tsx`, `product-search.tsx` |
| MegaFrame | `editor.js`, `studio/index.html` |
| MegaFlyer | `site/index.html`, `site/studio/index.html` |

Coherence results (compatibility tree compared with the untouched candidate):

| Group | Result |
|---|---|
| Sales | 59/68 Node test files pass, identical to the candidate. The other 9 need a database or browser in both trees. `r6-write-safety`, `official-import-recovery`, `unified-import` and the promotion import tests pass. |
| PTG | `tsc --noEmit` clean. The six deploy-gate test files pass (31 tests). `next build` succeeds, and every exported page and `release.json` carries 2026120203. Lint has 51 errors against 57 on the candidate, all pre-existing. |
| MegaFrame | 2/2 test files pass. |
| MegaFlyer | 18/18 test files pass. |

`scripts/prepare-forward-rollback.mjs` now enforces central-registry coherence: selected modules map to the new sequence and all others stay at their current sequence. A non-Sales rollback requires a separately reviewed Sales registry-only commit that changes only `updates/index.json`. Without it, hosted verification (`qa/verify-hosted-updates.mjs`) fails and the update panel reports "module release differs". The fixture test covers sales-only, flyer with registry, a missing registry commit and a registry commit that changes more than the registry.

Actual-tree preparation produced `PREPARED_REVIEW_ONLY` for seven scopes. Each scope's checks covered parent = current head, unchanged protected files and `supabase/`, the registry mapping and, for Sales, the retained `branchline_save_sale_once` client. All 135 checks passed and no refs moved.

| Scope | Commits prepared |
|---|---|
| Sales (Workspace and Sales Tracker) | Sales |
| PTG (PTG, Data Desk, MegaPost) | Sales registry and PTG |
| MegaFrame | Sales registry and MegaFrame |
| MegaFlyer | Sales registry and MegaFlyer |
| MegaFrame + MegaFlyer | Sales registry, MegaFrame and MegaFlyer |
| Sales + PTG | Sales and PTG |
| All four (full workspace) | Sales, PTG, MegaFrame and MegaFlyer |

Applications that share a repository cannot roll back separately: Workspace with Sales Tracker, and PTG with Data Desk and MegaPost.

Data and write safety (synthetic, portable PostgreSQL 17.12, full CI SQL chain): the run printed `LOCAL_CHAIN_PASS`. Its checks covered:
- sale, promotion, inventory and import receipt replay with conflict rejection;
- client cutback preserving candidate data;
- the legacy write pause rejecting old writers and raw DML while receipt paths and existing records survive.

The rollback publishes no database change. Live sales, returns, inventory movements, customers and saved projects stay in place because only interface files change.

Not verified:
- hosted artifact identity;
- rendering of candidate-created projects in the baseline MegaPost editor;
- applying the candidate SQL to a copy of the actual production data;
- a live browser cutover.

A cached baseline client that bypasses the receipt RPCs needs the legacy write pause until the compatibility build is verified live. Production publish and the write pause remain unauthorized. HOLD.
