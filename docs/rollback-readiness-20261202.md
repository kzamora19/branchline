# Rollback baseline for Branchline 2026.12.02.2

Release 2026.12.05.1 was deployed to production on 2026-12-06; see [consolidated-release-20261205.md](./consolidated-release-20261205.md). The HOLD statements below record the pre-deployment state. Immediate pre-cutover production refs for forward rollback: branchline b53afa3 (hotfix #114), PTG c8374d1 with `ptg-products` v41, MegaFrame 63e70ef with controller v10, Flyer 0ecc8e9 with controller v13. The captured controllers and the earlier private package objects are retained. Roll back only forward, at a higher sequence; never restore a database snapshot.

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

Four production Supabase projects returned ACTIVE_HEALTHY. The Dec 2 read-only baseline observed PTG ptg-products v40, MegaFrame megaframe-editor-delivery v9 and studio-private-package-issuer v5, and MegaFlyer flyer-editor-delivery v12 and studio-private-package-issuer v20. Function versions are not private package identities. The Dec 5 check below later verified current project configuration and deployed function source against the protected full sets, and MegaFrame/Flyer package bytes against their deployed controller digests. Runtime secret values remain unverified. Keep full pointers and digests only in restricted operational storage.

## December 5 — current hosted state and artifact check (read-only)

- Live production release manifests and their current entry-page stamps/check assets pass read-only verification at the recorded pre-release sequences: Sales `2026120201`, PTG `2026120102`, MegaFrame `2026113002`, and Flyer `2026113002`. The live central registry is stale: workspace `2026.11.25.4`, Sales `2026112504`, and the other modules `2026112503`. The candidate hosted-update verifier therefore correctly fails against this undeployed candidate (Sales candidate sequence `2026120501`). No production push or deployment was attempted.
- Source-scoped read-only Edge Function inventories returned all active: Sales 9, PTG 9 (`ptg-products` v41), MegaFrame 2 (`megaframe-editor-delivery` v10; package issuer v6), and Flyer 6 (`flyer-editor-delivery` v13; package issuer v21). Current remote configuration and function source were downloaded to the restricted local runner with per-file hashes. Comparison against the protected Dec 5 full sets found matching configuration and function-source hashes for every file; regenerated inventory metadata differed, but function slug/version/status/JWT-verification maps were identical.
- The current MegaFrame and Flyer delivery controllers pin immutable private package paths and SHA-256 values. The actual Storage objects were read and their bytes matched those controller-pinned hashes: MegaFrame 8,078,245 bytes; Flyer 1,671,798 bytes. Full pointers and digests are retained only in restricted runner evidence, not this repository.
- Read-only database checks found the scheduled-report switch and campaign-attribution RPC absent from all four current production projects; the Sales scheduled-report delivery function is also absent from its deployed function inventory. This confirms those candidate migrations/functions are not active. The first names-only secret inventory using the four locally DPAPI-protected source tokens was rejected with HTTP 403 for missing `edge_functions_secrets_read`; no values were read. Follow-up inventories on 2026-12-06 used temporary 7-day project-scoped tokens with only Edge function secrets read access and succeeded for all four projects: PTG 18 names, Sales 16, MegaFrame 11, and Flyer 11; no values were read. These temporary tokens were separate from the existing backup tokens. The initial Dashboard session exposed only the Backup Vault in a staging-named organization; the MegaFrame account exposed MegaFrame Studio and Flyer Studio, while the BRANCHLINE TEST account exposed First Megasaver PTG and Ken's Project.
- The live schemas contain no candidate sale/inventory receipt or import-recovery tables. Sales has a `sales_import_batches` history table, but it has no status/receipt columns. Therefore the database cannot attest that there are no uncertain interrupted client imports; reconcile any in-flight work during the coordinated quiet window rather than treating absent receipt tables as a zero-pending result.
- During the 21:15 PHT quiet-window check, all four databases had zero active other client queries and zero idle-in-transaction client sessions; Sales had no import batch created in the prior 24 hours. These are point-in-time signals only and do not prove earlier or client-side multi-step imports completed. The check used explicit read-only transactions; no production writes were paused or made.
- At 21:44 PHT, the owner confirmed that the operator found no unresolved recent Sales Tracker imports or writes and reconciled any uncertain outcomes against source records. This is a time-bounded human attestation, not database evidence or verification of other applications; repeat the in-flight reconciliation during any future cutover window.
- This closes the project-config/function-source comparison and package-byte/hash checks for the captured projects, but not private runtime secret values or old-client browser/workflow coverage (the latter was completed separately on isolated clones on December 6; see below). A focused pinned baseline-client sale submission against the additive candidate schema passed on 2026-12-05 in the isolated Sales clone: the UI showed two synthetic transactions totalling PHP 51.18, and an aggregate-only database check found the new QA invoice once and its stock reduced from 3 to 2. Scope and offline dependency limitations are detailed below. Recent Sales import/write outcomes have an operator attestation; the database cannot prove this, and reconciliation must be repeated for all affected apps in any future cutover window. HOLD.

## December 5 — focused rollback/cutback rehearsal (synthetic)

- `node --test tests/rollback-preflight.test.mjs tests/prepare-forward-rollback.test.mjs` passed 9/9 using the pinned local source fixtures. Forward rollback preparation remains review-only and did not move refs.
- Re-ran the official transaction-recovery SQL chain on a fresh disposable PostgreSQL 17.12 container, including the candidate recovery install twice, backup/restore receipt replay, and the post-upgrade legacy-client cutback test. The cutback test confirmed the newer synthetic sale/customer/line/allocation record and candidate receipt/snapshot/serial evidence remained intact after a distinct legacy-client sale; that separate stock deduction occurred exactly once.
- The legacy-write-pause test confirmed legacy sale/inventory writers and raw DML are rejected while paused, receipt-protected paths still work, existing records remain unchanged, and the pause is audited. The disposable container and dump were removed afterward.
- A second rehearsal used a template clone of the protected Sales restore inside the local Supabase database container. With the clone isolated on an internal-only network, the candidate installer (including a repeat install), `official-recovery-verify.sql`, backup seed/replay, client cutback, and legacy-write-pause SQL tests all passed. The first seed attempt correctly failed because this production-data clone lacked the CI-only synthetic account/branch fixture; that fixture was added only to the disposable clone before rerunning. The preserved source database remained at 14,939 sales and 38 inventory snapshots; the clone had only the one expected synthetic sale and snapshot in addition, and zero Storage objects. Cutback and pause test transactions rolled back. No production or staging writes occurred.
- The exact restored Sales schema now has SQL-level cutback evidence and focused pinned-old-client browser coverage. After the initial CLI startup issue, the full local Supabase stack ran on the egress-blocked internal network behind loopback-only relays. The pinned Sales client commit `d922d0e8b8eac817c4b27e814ab21830ab0d90aa` was served offline with cached Supabase JS 2.89.0 and SheetJS 0.18.5; only the temporary copy's hosted `/branchline/` static prefix was adapted to the local root. The browser saved one synthetic CASH/pickup sale against the candidate schema. The Sales UI moved from one synthetic transaction (PHP 49.95) to two (PHP 51.18); an aggregate-only database check found the test invoice exactly once and the QA product's stock reduced from 3 to 2. No production or staging writes occurred.
- This Dec 5 browser result covered ordinary non-serialized sale submission only; the December 6 follow-up ("Old Sales client compatibility" below) covers address autocomplete, spreadsheet imports and the other Sales workflows. Recent Sales import/write outcomes were manually reconciled as noted above; repeat this check at a future cutover, and do not treat it as database receipt evidence. Keep deployment HOLD.
- After evidence capture, the disposable stack, relay, clone volumes and temporary client/dependency copies were removed. The protected restore volumes remain present and separate.

## Mandatory pre-release gates

- [x] Verify production source SHAs and preserve all four source refs.
- [ ] Freeze/verify actual hosted manifests, deployed artifacts and their release sources; resolve stale registry values. The candidate registry matches all four pinned release manifests; the hosted registry still needs coordinated publication and verification.
- [x] Capture a full encrypted set for each of the four production projects; verify Vault read-back checksums and register the sets. Storage object bytes were included where present.
- [x] Restore each set in isolation and compare database/Auth data and actual Storage objects; separately verify configuration and deployed functions against captured evidence. Keep all customer data, private packages, credentials and database exports out of public GitHub, workflow logs and public artifacts. (The Dec 5 full sets passed `DATABASE_AUTH_STORAGE_MATCH` and are marked `restore_verified`; hosted project config and function-source hashes match the captured sets. Runtime secret values remain open; old-client behavior was verified on December 6 on isolated clones (below). See `docs/backup-vault-setup.md`.)
- [x] Capture existing private package pointer, full digest and feature switches securely; verify private package and backend version rollback. (December 6: isolated controller rollback rehearsal passed 16/16; see "Private package and controller rollback rehearsal" below.)
- [x] Verify old browser builds against the exact additive candidate schema, including writes performed by new clients. December 6, on isolated clones of the protected production restores: the pinned old Sales client passed imports, sales, edit/delete, inventory and transfer workflows plus the write-pause cycle (see "Old Sales client compatibility" below). The production PTG client `c8374d1` passed login, Product Master and Price Memo imports, product search, Maintenance Mode on/off and a Logo Manager Storage upload against the candidate PTG SQL and Edge Functions. The baseline MegaPost editor retrieved and rendered a candidate-created cloud project without changing it (see "Old PTG, Data Desk and MegaPost client compatibility" below). Recent Sales import/write outcomes were manually reconciled at 21:44 PHT; repeat in-flight reconciliation for all affected apps during any future cutover window.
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

HOLD. No production deployment, production source database modification, or production switch change has been performed; staging remains untouched. Disposable test resources were removed as documented below. Four full and four database-only encrypted backup sets have since been exported read-only, verified and registered in the private Vault. On December 4, Sales production ciphertext passed offline preflight and local database/Auth apply after fixing overlapping managed-schema imports and recreating the disposable target. All 123 imported COPY tables and 306,653 rows, including 24 Auth users, match the captured SQL by counts and sorted-row SHA-256 in `scripts/backup-vault-restore-verify.mjs` (`DATABASE_AUTH_STORAGE_MATCH`). Both sequences and every declared policy, trigger, function, constraint, index and RLS flag are present; all 23 triggers are enabled. This capture has no Storage buckets/objects. Original SQL hashes were reverified before retry. After a recovery-key rotation the same day, all four projects were re-captured, and all four isolated restores passed `DATABASE_AUTH_STORAGE_MATCH`. Sales: 306,664 rows. PTG: 52,869 rows and 51 Storage files. MegaFrame: 33 rows and 4 editor-release files. Flyer: 76 rows and 45 files. Every Storage file was read back with a matching SHA-256; see `docs/backup-vault-setup.md`. On December 5, the four protected pre-release full sets were also restored in fresh local stacks and passed `DATABASE_AUTH_STORAGE_MATCH`; their Vault registry records are marked `restore_verified`. This verifies database/Auth/Storage only. The business-cutover comparisons in step 3 below, runtime secret values, and pending receipt reconciliation remain open. On December 6, old Sales, PTG/Data Desk and MegaPost clients passed their browser workflows against the candidate schema on isolated clones (sections below); this is clone evidence, not a live cutover. Current hosted project config/function source hashes and MegaFrame/Flyer package digests were compared read-only against the capture; see above. On December 5 the unattended schedule was registered and an actual unattended run verified all four database sets; retention pruned the retired-key sets (see `docs/backup-vault-setup.md`). The Backup Management Center passes its tests but is not deployed. The forward-rollback rehearsal on actual candidate trees and focused synthetic cutback tests passed (below). P&L remains deferred. Do not represent this runbook or source refs as full rollback readiness.

## December 3 — full and database-only encrypted backup capture

The private runner captured all four production sources during the coordinated quiet window, first as full sets and again as database-only sets. Each encrypted set was uploaded, read back and checksum-verified before registry insertion. A separate read-only Vault query confirmed eight verified registry records and two matching objects per set (ciphertext chunk plus manifest). Actual Storage object bytes were included in the full sets for the source inventories that contained objects. This verifies capture and transport, not decryption, restoration, application compatibility or rollback readiness. No production deployment or staging change occurred.

## Post-release data preservation — additional mandatory gate, December 2

Rollback means a **forward application release with the prior compatible interface**, not restoration of a pre-release database snapshot. Keep the live database, storage, Auth accounts, encryption scopes/keys, receipts, audit histories, and all committed records. Do not clear browser IndexedDB/localStorage, unregister existing app installations, or delete draft vaults as a rollback step. If the old editor cannot read a new project format, preserve its authoritative cloud/local copy and keep the compatible newer editor available for that project rather than converting or overwriting it destructively.

### Verified isolated evidence

- [Branchline run 46854603272](https://github.com/kzamora19/branchline/actions/runs/46854603272): both PostgreSQL 16 and 17 passed the new post-upgrade client cutback regression plus existing dump/restore and receipt tests. New-writer-created synthetic invoice, customer name/city/barangay, line items, allocations, inventory snapshot, serials, sale/inventory/import receipts stayed intact after the old authenticated writer recorded a distinct invoice. The expected separate stock deduction occurred exactly once. See `supabase/tests/official-client-cutback-preserves-data.test.sql`. The synthetic test write is rolled back. This checks the existing writer API and fixture data, not a complete old browser or hosted production schema.
- [PTG validation PR #106](https://github.com/kzamora19/first-megasaver-ptg/pull/106), [isolated Studio cutback run 46854764769](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46854764769): the pinned baseline MegaFrame and MegaFlyer editors reopened representative newer synthetic cloud projects using real isolated Auth, without changing the authoritative ciphertext. This does not prove hosted package/controller rollback or compatibility with all document features. No private bundle was published.
- The MegaPost project/template API dispatch and payload limits are identical in the pinned pre-release and candidate source. Prior candidate Auth tests covered cross-session retrieval and stale revision rejection. On December 6 the baseline editor rendered a candidate-created design in a real browser (see "Old PTG, Data Desk and MegaPost client compatibility" below). MegaFrame vault source is identical; MegaFlyer retains its envelope format but adds ordered operations. These source observations are not a substitute for full old-client browser/workflow verification; the focused sale-submit test is recorded above.

### Fail-closed operational rules

1. Freeze writes only where necessary during switch; wait for in-flight saves/uploads and identify any uncertain responses. Reconcile each incomplete receipt/import plan against the live database; no blind retries. The old client calls existing RPCs directly and can bypass new idempotency guards, so do not resume unrestricted old-client writes merely because the isolated distinct-invoice test passed. Preserve the candidate write-safety path in a rollback-compatible UI build, or keep affected writes paused until compatibility and safe replay are verified. No automatic destructive migrations, drop/truncate, snapshot restore, or reverse of data-bearing migrations.
2. Before cutback, securely preserve a fresh backup of the **current** data (including changes since deployment), current private object versions and all unsynced drafts. Verify backup recoverability and sufficient retention. Database backup alone does not contain actual Storage files. Keep backups private; never commit business records or secrets.
3. Compare pre-/post-switch evidence in authorized restricted operations tooling: invoice and line identities, customer fields, returns, serials and inventory movements, saved project identity/revision and content digest, receipts and audit records, scoped by branch and relevant cutover window. Retain exact record fingerprints securely; reconcile differences and intentional concurrent writes. Counts alone are not sufficient.
4. Reopen a representative new-version-created project in each old/compatibility editor using an independent authorized session; verify full content, no silent conversion/overwrite and role isolation. Until exact hosted artifacts, representative new features and client-only draft survival are tested, do not certify all saved projects. If compatibility fails, keep the newer editor or use a read-only/export recovery path.
5. Release remains HOLD until the complete backup/restore, live-artifact preservation, old-client duplicate/replay safety, and project compatibility gates are verified. Production rollback must itself be approved and validated as a new monotonically versioned release. No production actions were taken in this checkpoint.

## December 2 — completed isolated Studio cutback and policy checks

- [PTG run 46854764769](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46854764769) completed successfully. Logs confirm both pinned baseline MegaFrame and MegaFlyer private editor/vault builds opened newer synthetic cloud projects, retained authoritative ciphertext, and passed isolated real Auth, account separation and revoked-session tests. No hosted artifact identity or complete feature equivalence is asserted.
- Initial MegaPost test run 46856062494 failed on a disabled Retrieve button: the new baseline browser context had not listed and selected a cloud project. The test setup was corrected without changing application code. [Retest 46874231104](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46874231104) completed successfully, including both builds, previous editor retrieval, unchanged synthetic cloud record with new-only photo sharpness setting, full candidate browser regression and mobile test. That CI test used a mocked backend; real-browser rendering in the previous editor was verified separately on December 6 (below). Source/API and prior isolated real-auth evidence supplement this mocked browser test.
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
- a live browser cutover.

Old PTG/Data Desk and MegaPost client behavior was verified on an isolated clone on December 6; see below.

## Old Sales client compatibility (December 6)

Setup:
- The protected Sales production restore volume was copied read-only into a new clone on an internal-only Docker network (no egress).
- All release SQL was applied twice to a fresh database there: recovery install, campaign attribution and scheduled reports. Each run exited 0, so the SQL is idempotent. Scheduled-report cron SQL was not run because reports stay off.
- The client is the pinned pre-release Sales source, with the exact public libraries (supabase-js 2.120.0 and SheetJS 0.20.3) served locally. CSP allowed only the local API and the PSGC address API.

Static compatibility:
- Catalog diff, original vs. candidate, covering policies, triggers, columns, grants, functions, RLS and constraints: 3,050 → 3,256 objects. 0 removed, 0 changed, 206 added.
- The only additions on existing tables are the three `z_legacy_write_pause` triggers on `sales`, `sale_lines` and `inventory_snapshots`. They pass through while unpaused.
- All 156 original public functions are byte-identical. All 56 RPC names used by the old client still exist with unchanged definitions.
- New campaign-attribution foreign keys use `ON DELETE RESTRICT`. Once attribution links exist, the admin `wipe_all_data` action fails closed instead of deleting linked profiles or calendar events.

Old-client browser workflows, using synthetic QA dealer, branch and users. Every result was checked with aggregate-only database queries:
- Legacy product import: 3 products.
- Paired stock and serial inventory import: 10 units, 2 serials, 1 snapshot.
- Sales-history import: 2 sales, 3 lines. Branch-mapping and confirm dialogs worked.
- Live sale with PSGC city and barangay autocomplete, Delivery, and a delivery-guarantee row: stock went from 3 to 2.
- Legacy write pause: sales paused → the old client's save was rejected with "Writes are paused until a compatible Branchline build is verified. Nothing was saved."; 0 rows written; stock unchanged. After unpausing, the same draft saved once.
- Admin edit sale and admin delete sale (`admin_delete_sale`): the sale was removed, its stock was returned (1 → 2) and a deletion record was kept.
- Inventory adjustment (`adjust_inventory`): 5 → 4 → 5. On the first attempt, the modal stayed open after the 204 response; the data was saved. A retry closed in 1.2 s.
- Inventory transfer (`submit_inventory_transfer`): the old rule correctly required a source-branch BM. With a synthetic BM, transfer QACMP-000001 was saved as `pending_approval` with stock reserved. Device push failed as expected because Edge Functions are not deployed on the clone.
- Restored production sales were preserved throughout: 14,939 before the tests, plus synthetic rows only.

Cleanup: the clone stack, volumes, network, relay, harness and synthetic credentials were removed. The protected restore volumes remain.

## Old PTG, Data Desk and MegaPost client compatibility (December 6)

Setup:
- The protected PTG production restore volumes (database and Storage) were copied read-only into a new clone on an internal-only Docker network with no DNS or egress. Loopback-only relays exposed the API and database.
- Backend: the candidate (`e9f20ed`) `ptg-*` Edge Functions with production default switches. `PTG_ENABLE_REVIEWED_CATALOG_WRITES` and `PTG_ENABLE_DISPLAY_TAG_TRACKING` stayed off. Function npm dependencies were fetched once for boot, then egress was removed again.
- Both candidate PTG SQL files (`official-catalog-receipts-candidate.sql`, `official-display-tag-tracking-candidate.sql`) were applied twice to a fresh database. All four runs exited 0.
- Client: the production PTG build `c8374d1` (sequence 2026120102), built with the production Pages flags and pointed at the clone. CSP allowed only the local API.
- Synthetic `SYSTEM_ADMIN` test account, created on the clone only.

Static compatibility:
- Catalog diff, original vs. candidate, covering functions with ACL and security mode, relations, columns, constraints, indexes, triggers, policies and namespaces: 1,910 objects before. 0 removed, 0 changed, 79 added.
- All additions are in the new `ptg_recovery_private` and `ptg_display_private` schemas, plus four new service-role-only public RPCs. No trigger, policy, index or constraint was added to an existing table.
- The candidate `ptg-products` function only adds new action cases behind the two switches above. Existing actions are unchanged.

Old-client browser workflows, each checked with aggregate-only database queries:
- Login through `ptg-auth`.
- Data Desk Product Master CSV import: 3 received, 2 inserted, 1 updated. `product_master` went from 12,340 to 12,342, and one audit row was added.
- Data Desk Price Memo CSV import: 1 memo imported. `price_memos` went from 283 to 284, `memo_products` from 18,336 to 18,338 and campaigns from 127 to 128, with an audit row.
- Product search found the imported memo product with the expected SRP and cash prices.
  - The first browse-all search on the cold clone hit the existing 8 s `authenticator` statement timeout. The search took 4–5 s warm on the test laptop.
  - The search function is unchanged from production, so this is not a candidate regression; a retry succeeded.
- Maintenance Mode on, then off: branches showed Offline, then Online, with audit rows.
- Logo Manager upload to an empty promo slot: `logo_assets` went from 48 to 49 and `storage.objects` from 51 to 52, with a 2,042-byte `ptg-branding/promo/` object. The preview used the clone's internal API host; this is a test-harness artifact only.
- The new candidate tables stayed empty because the switches were off.

MegaPost cross-version:
1. The candidate editor saved a branch cloud project with the new-only `photoSharpness: 75` setting, stored as revision 1.
2. The baseline editor, on the same origin and session, listed and retrieved that project and rendered the artwork preview. The baseline ignores the new sharpening setting and renders the unsharpened photo.
3. The stored record, including its MD5, revision and timestamp, was identical before and after the baseline retrieval and render.
4. A baseline re-save produced revision 2 and kept `photoSharpness: 75`, so a later roll-forward keeps the setting.

Not exercised:
- external official-catalog photo search, because a production host is blocked offline;
- device push;
- a live cutover.

Cleanup: the clone stack, volumes, network, relay, worktrees, builds, fixtures and synthetic credentials were removed. The protected restore volumes remain.

## Private package and controller rollback rehearsal (December 6)

The test ran the captured, unmodified MegaFrame and MegaFlyer delivery controllers in Deno 2.9.8 with network access denied:
- PTG authorization was replaced by a local stub.
- Storage reads came from copies of the pinned objects taken from read-only mounts of the protected Dec 5 restore volumes.
- Any other outbound request was refused.

Each app passed 8 checks (`PACKAGE_ROLLBACK_REHEARSAL_PASS 16/16`):
- The controller source and shared policy hashes match the Dec 5 production capture manifest.
- The restored pinned package bytes match the controller digest (MegaFrame 8,078,245 bytes; MegaFlyer 1,671,798 bytes).
- The current controller delivers the pinned package.
- A forward controller pinned to a new immutable object delivers that object.
- Rolling back to the captured controller delivers the previous package exactly, while the new object stays in place.
- Rollback fails closed (503, no HTML) if the previous package bytes change.
- Rollback fails closed (503, no HTML) if the previous package is deleted.

The full pointers, digests and controller source stay in restricted runner evidence only.

Operational rule: never delete or overwrite a previously pinned package. Roll back by redeploying the captured controller. Feature switches for campaign attribution and scheduled reports are absent in production, and reports stay off.

The rehearsal used a synthetic stand-in for the candidate package. The actual candidate package digest must be captured from the immutable upload at cutover.

A cached baseline client that bypasses the receipt RPCs needs the legacy write pause until the compatibility build is verified live. Production publish and the write pause remain unauthorized. HOLD.
