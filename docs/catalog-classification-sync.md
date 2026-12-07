# Private catalog classification synchronization

The owner-controlled encrypted runner already holds pinned database connections to Sales, PTG and Backup Vault. The standalone script reuses them without introducing browser credentials, sharing tokens between projects, or modifying backup tasks.

- Preview: `node scripts/catalog-classification-sync.mjs --preview`
- Apply: `node scripts/catalog-classification-sync.mjs --apply` with the owner's existing private-runner credentials loaded and `BRANCHLINE_CLASSIFICATION_SYNC_ENABLE=OWNER_APPROVED_PRIVATE_RUNNER`.
- The script requires healthy verified Sales recovery coverage, bounds the correction to at most 500 records by default (maximum configurable 2000), and accepts only exact-barcode consistent PTG evidence. The database repeats conflict/stock checks under lock and audits every correction.
- An empty safe plan is a successful no-op. Uncertain results must be reconciled against the private repair audit before retry.
- Source lookups use read-only PostgreSQL sessions; prices, quantities and serials are excluded.
- Preview and apply are separate execution modes; each apply rebuilds a current bounded plan. Do not run this from public CI or save credentials in this repository.
- To enable recurring operation, install and validate the script on the existing encrypted private runner, then register a separate scheduled task using the existing DPAPI-protected credential-loading workflow. Do not modify or replace the backup task. No recurring task is registered by this candidate.
