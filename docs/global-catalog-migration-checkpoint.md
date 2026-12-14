# Shared catalog migration: staging checkpoint (2026-12-13)

## Verified inventory of product identities (read-only production comparison)
- Sales Tracker: 11,050 unique active barcodes, 44,200 branch records, no differences across the four existing branches.
- PTG: 16,293 raw barcode rows; 9,726 normalized identities; 6,567 padded/unpadded duplicate groups (6,518 compatible, 49 conflicting descriptions).
- Shared across both: 9,655; Sales Tracker only: 1,395; PTG only: 71; union: 11,121.
- SRP register: 7,515 rows.
- Strict reconciliation planner: 9,951 ready, 1,170 review. Field conflict counts overlap: 930 description, 346 SRP identity, 181 SRP amount.
- No production product was altered or deleted. The counts describe the observed snapshot, not a future migration manifest.

## Completed staging
- Canonical table and administrator-only writer installed.
- Compatibility writer and authorized branch-context reader installed.
- Synthetic rollback transactions verified: normalized deduplication, no-copy new-branch read, other-branch and other-dealer isolation, anonymous denial, replay, blank metadata, preservation of confirmed metadata, atomic rollback when the legacy writer rejects a write, unchanged sale-line count, serial count and stock quantity.
- Blank metadata compatibility test temporarily used the currently deployed production writer and removed the obsolete staging brand constraint within a transaction; rolled back. Staging and production legacy writers differ.
- New staging catalog has zero persisted fixture records.
- Security advisor returned no findings naming the new catalog objects; pre-existing advisory findings remain outside this change.

## Candidate compatibility follow-up

- The staging catalog reader retains active branch-only products and current branch metadata, including legacy product IDs. Canonical-only products remain available in an authorized branch context. Legacy-deletion audit inserts mark the canonical row so catalog fallback cannot resurrect a product deleted through the legacy deletion RPC. The canonical row stays available for migration reconciliation.
- Canonical imports reject null barcodes, acquire catalog row locks in barcode order, and preserve the current description on a blank update even when the insert snapshot predates a concurrent edit. This ordering covers the canonical upsert. It does not coordinate independently deployed legacy writers.
- The foundation acceptance script includes the actual candidate SQL. Sales Tracker staging acceptance uses synthetic transaction fixtures and rolls them back. The branch-read fixture checks legacy visibility, deletion, inactive records and branch isolation. The cutback fixture verifies candidate and legacy readback after import replay and compares sales, sales lines, stock, serial and customer rows before and after the write.
- The Backup Vault registry reports the 2026-12-11 Sales Tracker and PTG full sets as checksum-verified. Both sources are marked stale, with 2026-12-07 as the latest restore verification. Fresh recovery evidence must come from the enrolled runner and an isolated restore of the exact release backups.
- Production still uses the legacy branch-creation RPC that copies product rows. PTG product master, SRP and promotion catalog paths were identified for integration. Neither application has cut over to the shared catalog.

## Release HOLD
1. Resolve or explicitly retain conflicting cross-app product identities, descriptions and SRPs using authorized source precedence. Do not drop existing searchable products just because they need review.
2. Integrate canonical reads and writes into both applications; migrate or bridge every legacy writer (inventory, classification, SRP, deletion, branch creation, import receipts) before treating the new table as authoritative. Do not activate the candidate direct global writer in production while legacy writers can bypass it.
3. Preserve branch stock, serial, sales, delivery, return, transfer, and promotion semantics. The temporary compatibility writer still creates legacy branch rows; this is not the final no-duplication architecture.
4. Integrate promotions and PTG product/SRP lookup; retain explicitly branch-specific and restricted memo scope.
5. Reconcile concurrent writes, lock/timeout behavior, fresh backup evidence, rollback retaining new records, full authenticated browser acceptance across roles, and future-branch transaction tests.
6. Release as a coordinated migration; only then label Sales Tracker imports Global catalog.

## Rollback
Before any production cutover the candidate can be removed independently because no production clients or writers depend on it. In staging, remove the two phase-2 functions, then the phase-1 function and table only if no canonical records are present. After cutover, a destructive drop is NOT an acceptable rollback: preserve any new records and replay verified writes into legacy compatibility structures first.

## Transaction and application integration rehearsal

- Both staging branch-creation overloads omit catalog copies. A synthetic future branch sold a shared-only product through the receipt writer, replayed the same request as one invoice, and reviewed a promotion within that branch. Standard-price tests rejected a conflicting replacement and a salesperson write. A later legacy import preserved the historical line description and price.
- The staging statement trigger mirrors consistent administrator product writes. Optional-field handling on staging still differs from production. Compatibility imports continue to populate legacy branch records. Concurrent writers and the remaining inventory and return paths require acceptance before cutover.
- The cutback fixture calls the projection twice inside a rolled-back transaction. It compares full stock, serial, and customer rows and checks that the invoice and line survive. The projection takes table locks and temporarily suspends the insert-only inventory initializer during its own insert to avoid manufacturing zero-stock records. It restores the initializer before returning. It must run under the migration owner during a coordinated cutback.
- A read-only planner pass found 9,951 compatible identities and retained 1,170 conflicts at their original destinations. The retained entries contain 1,170 Sales identities, 1,818 PTG aliases and 697 price references. The planner excludes them from shared writes. It does not publish data.
- The paired Data Desk draft is kzamora19/first-megasaver-ptg#127. The shared reader is limited to paired staging URLs. Hosted authenticated browser acceptance, the complete two-app cutback, and fresh recovery verification remain open. The last backup run reported VAULT_CAPACITY_GUARD.

## Inventory and returns acceptance

The staging inventory reader now resolves active shared products in authorized inventory branches. Legacy records override the shared fallback, including local inactive exclusions. Both stock importers preserve existing catalog metadata and invoice history. An administrator's new inventory identities use the shared table. The existing non-administrator path for previously unknown products still uses compatibility records.

The synthetic staging transaction verified both stock writers, receipt replay, a sale and return replay, a cancelled transfer, and receipt of a serialized transfer. Both branches were created inside the fixture. The same assertions passed with the production versions of the inventory writers temporarily loaded and patched in a rolled-back staging transaction. The installed migration passed the four catalog SQL fixtures and a separate 8,321-row inventory import with 821 nonzero units under an eight-second statement timeout. All fixtures were rolled back.

The local return tests used a disposable schema built from staging table, function, trigger and policy definitions. The repository migration folder alone lacks the foundational schema. The paired application tests and hosted database tests do not establish signed-in browser acceptance or a verified production backup.

## Shared writers and history preservation

Install global-catalog-writers.sql after the inventory bridge, followed by global-catalog-preservation.sql in the same release transaction. The latter removes the legacy metadata update path that rewrites sale lines in production. The insert initializer remains in place. The migration rejects an unexpected initializer structure. An isolated staging transaction with the production initializer definition passed the future-branch sale, edit, import and cutback fixture.

Sales Tracker staging passed the writers, receipts, transactions, cutback, branch-read, inventory and volume acceptance scripts. These run as synthetic database roles and roll back. The stock-only addition path uses an insert-only RPC under the existing staging switch. Existing active branch copies are synchronized on import. Missing copies are projected only during explicit legacy-client cutback. No historical invoice edits are needed for classification.

The staging results do not authorize a release. Production lacks parts of the staging import-plan schema. Verify those dependencies, both authenticated browser sessions and role isolation, concurrent import behavior, the paired application cutback, and fresh encrypted backup restores before enabling the clients. The Backup Vault still reports stale recovery evidence for both sources.

The receipt fixture also passed in a rolled-back staging transaction using both production import-plan function definitions and the missing classification wrapper supplied here. The plan used the existing import_unified_products operation. The stock-only addition and classification RPCs are separate calls. Do not submit them as plan operations on a deployment whose dispatcher lacks them.

Two overlapping staging requests for the same synthetic barcode completed under the eight-second limit and both rolled back. This checks lock acquisition and release only. A committed cross-application race still needs isolated acceptance. The local forward-rollback test passed against all four pinned repositories using synthetic release evidence and unchanged refs.


## December 14 follow-up: PTG catalog-only search and promotion publication

- Read-only production verification: barcode 00066088 (EUROTEK ER-295IN) exists in both catalogs; Sales Tracker has three available units and three available serials. PTG has no matching SRP or memo row. The deployed search originates only from memos and SRP, so master-only products are not discoverable. PTG has 9,167 of 16,293 master rows without an exact matching SRP or memo barcode; normalized aliases may reduce that count.
- Paired application PR #127 adds a catalog-only fallback to both current search signatures, keeps memo/SRP precedence and restricted filters, returns null prices, disables print queue selection, and provides exact prior function definitions for rollback. Eleven synthetic SQL assertions passed in the isolated integration project inside a rolled-back transaction. Authenticated browser acceptance and actual production execution remain open.
- Legacy promotion publication still replicates rows per Sales Tracker branch. December 14 production counts confirm all nine non-Daikin PTG files saved 628 rows. MKGT-91 subsequently reached all four branches. SP119, SP124, SP126, SP128 and SP131 lack Ilagan destination records. SP121 (Daikin) has no matching imported PTG memo or Sales Tracker promotion. Its source PDF was not available; do not infer or fabricate missing prices or offers.
- Paired app changes cap branch publication requests at 25 rows, retry confirmed canceled SQL statements once, distinguish completed imports with notes from pending or blocked destinations, and expose validation and blocked-job messages. The regression test is committed; the latest full CI/browser run must still be verified.
- Central promotion registry already has a controlled all-branches import route and production capability switches; no December 14 memos in this batch were found in its central registry. Do not equate legacy and central counts or copy branch pricing blindly. Global promotion integration still requires source-identity reconciliation, consumer acceptance (including future branch applicability and actual sale matching), and migration/cutback tests. Do not delete or rewrite old promotion records or history.
- Release remains HOLD until paired release requirements, fresh encrypted backup/restore evidence, authenticated application acceptance and complete promotion migration are verified. No production data or schema changed in this follow-up.
