# Sales Tracker release evidence — 21 December 2026

Release status: **HOLD**. This is a record of isolated test evidence, not approval to deploy.

## Schema-only regression baseline

The Sales Tracker Staging project `wghvwtpdlxtlvdveejpd` contains the recorded migration `20261211032716_sales_tracker_staging_catalog_schema_only_baseline`. Its single statement is a schema-only snapshot; it is not the missing historical migration chain. The local copy `.staging-schema-baseline.sql` has SHA-256 `98677f5ed4d36ecfed6955ac39551dfc5fc88ebef62b8d2a42a7c949d894156e`. It is deliberately not included in this public repository because it includes private-schema definitions. Obtain it through the authorized staging database connection and keep it in a protected local environment. Do not use it as a migration or apply it to any hosted database.

On 21 December, read-only catalog comparisons found matching current staging and production column definitions, constraints and policies for `dealers`, `districts`, `branches`, `profiles`, `sales`, `sale_lines`, `sales_import_batches` and `branch_daily_history`, plus matching non-internal triggers for the three tables that have them. The same checks matched the disposable baseline. The normalized bodies of `import_daily_history`, `import_daily_history_with_payments`, `brand_sales_contribution`, `brand_key`, `admin_update_profile_with_sales_code`, `import_sales_history` and `import_unified_sales_history` also matched; security-definer status, volatility and result type were checked against staging. This is scoped evidence, not proof that the entire schemas or historical migration paths are equivalent.

With the pinned `@electric-sql/pglite` version from the existing workflow and the verified snapshot available locally, PowerShell can run the unmodified assertion sets using the explicitly selected isolated baseline:

```powershell
$env:BRANCHLINE_PGLITE = (node -p "require.resolve('@electric-sql/pglite')")
$env:BRANCHLINE_TEST_SCHEMA_BASELINE = (Resolve-Path .staging-schema-baseline.sql).Path
node --test payment-comparison.test.js sales-basis.test.js salesperson-codes.test.js
```

Result: 18 passed, zero failed, zero skipped. The original migration-chain setup remains the default when the baseline variable is absent. It still fails because the two historical files and complete chain are missing. In particular, the snapshot already contains the SRP fallback, so this alternate run does not exercise the historical fallback migration itself. Do not treat it as a passing historical-upgrade test.

The available remote branch references and their reachable Git objects were searched again on 21 December. No object path matched either named migration or an initial-schema SQL file. Encrypted backup archives have not been searched internally because that requires the owner-attended recovery key.

## Open release gates

- Authenticated staging acceptance across roles, branch scopes, real report totals, exports, printing and sessions is incomplete. Staging currently has three profiles and no sales, sale lines, stock or target rows; use authorized isolated test data and clean up only the test records.
- Current backup and restoration evidence is incomplete. The earlier scheduled task exited 3 after reporting an overlap. A subsequent scheduled database-only run completed successfully on 21 December for all four sources. The runner recorded Google Drive as its destination; the separate Vault health view still reports its four sources stale, with the last Vault checksum-verified captures on 14 December. These are separate destinations.
- Read-only Drive metadata checks matched the eight files in the new 21 December database-only sets and the nine files in their 18 December full-set bases against the private ledger by name, byte size and SHA-256. Each new database set references its retained, checksum-verified full base. This verifies ciphertext metadata, not decryption, Storage completeness or restoration. The database-set overlay onto its full base is not automated by the existing recovery tool.
- The owner-attended offline-key recovery rehearsal, current backup and post-deployment checks remain outstanding. Preserve the existing backup guardrails and never restore an older database over current transactions.
- The candidate is not merged or deployed. Finalize the release only after all gates pass.
