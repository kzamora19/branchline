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

## Release HOLD
1. Resolve or explicitly retain conflicting cross-app product identities, descriptions and SRPs using authorized source precedence. Do not drop existing searchable products just because they need review.
2. Integrate canonical reads and writes into both applications; migrate or bridge every legacy writer (inventory, classification, SRP, deletion, branch creation, import receipts) before treating the new table as authoritative. Do not activate the candidate direct global writer in production while legacy writers can bypass it.
3. Preserve branch stock, serial, sales, delivery, return, transfer, and promotion semantics. The temporary compatibility writer still creates legacy branch rows; this is not the final no-duplication architecture.
4. Integrate promotions and PTG product/SRP lookup; retain explicitly branch-specific and restricted memo scope.
5. Reconcile concurrent writes, lock/timeout behavior, fresh backup evidence, rollback retaining new records, full authenticated browser acceptance across roles, and future-branch transaction tests.
6. Release as a coordinated migration; only then label Sales Tracker imports Global catalog.

## Rollback
Before any production cutover the candidate can be removed independently because no production clients or writers depend on it. In staging, remove the two phase-2 functions, then the phase-1 function and table only if no canonical records are present. After cutover, a destructive drop is NOT an acceptable rollback: preserve any new records and replay verified writes into legacy compatibility structures first.
