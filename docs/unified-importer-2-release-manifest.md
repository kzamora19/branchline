# Unified Importer 2.0 — consolidated release candidate manifest

**State: HOLD — not authorized for deployment.** December 10, 2026 (PHT).
Scope: Branchline Workspace launcher + Sales Tracker shared importer, Branchline application (formerly PTG), Data Desk and its existing studio integrations. P&L remains deferred. No backup infrastructure reconfiguration.

## Pinned code and production baselines

| Repository | Existing production branch / commit | Candidate PR / validated application source |
| --- | --- | --- |
| kzamora19/branchline | main / 4d1b2ddedd9a10be7489db1be81362f18f5e9c2e | [draft #130](https://github.com/kzamora19/branchline/pull/130), code baseline 00d0fbed3456fea1e4e8e133486f3c15e6f80d4c (manifest changes are documentation only) |
| kzamora19/first-megasaver-ptg | migration/github-pages / 548a6e63b2f76ba2614cedfc64b733738cbadc49 | [draft #119](https://github.com/kzamora19/first-megasaver-ptg/pull/119), b1d8ea91cf5123d9dfb9d6145c7ef59d69497391 (latest browser test CI initiated) |

Do not release a moving branch. Reconfirm actual PR heads, file diffs, approved schema units and all latest CI conclusions immediately before requesting owner release authorization. No changes to IDs, base paths, accounts, existing transaction history or saved studio projects are intended.

## Evidence and outstanding gates

- Workspace previous head passed all eight workflows, including [stock safety/scale](https://github.com/kzamora19/branchline/actions/runs/48333880680) and [persistent integration](https://github.com/kzamora19/branchline/actions/runs/48333880558).
- Application previous head e1edf5fdf90c205f59b29cd25829660d21131a93 passed all seven workflows. New workbook journal, serialized-known-stock query and typed identity checks are in subsequent revisions. [Integrated typed writer and receipt tests](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48451938958) passed; verify latest head [build/browser preflight](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48452465297) before release.
- Original file dry run: locally read six XLSX memos via independent XML adapter and executed the candidate's row-parser logic (379 regular + 38 kiosk rows; no missing identifiers or periods, duplicate within-file barcodes, or zero SRP/Tag This detected). Three original PDF memos yielded 21 + 26 + 29 rows using independently extracted positioned text and the candidate's positional parsing logic. No missing required-field warnings. These adapters are not SheetJS/PDF.js browser-runtime verification; do not call this an authenticated browser import.
- Inventory and forecast source-shaped regressions pass. Actual original stock and forecast workbooks must still be reviewed in the candidate application with current authorized database context. Review true serialized flags, cutoff, omitted locations, catalog/SRP precedence and source exceptions.
- Browser reload test uses exported application UI and synthetic services, including mock memo-role classification. It verifies that modified request is blocked and identical one recovers once. It does not prove a live login, database recovery across devices, or cross-database atomicity.
- Workbook recovery journal is per browser tab/sessionStorage and hashed session identity. It contains hash and count only. It survives refresh in that session, not guaranteed browser closure, another tab or session change. Server receipts remain authoritative. Changed input after interruption must be independently reconciled; clear local marker only after verifying prior destination results.
- Integrated actual regular/kiosk memo writer test passed with existing writer definitions and synthetic tables. Actual Subdealer and named-promotion writer integration, typed memo search/history/downstream presentation, complete retention behavior, full six-app authenticated acceptance and backup visual check remain gates.
- Local container Git clone failed DNS resolution; no authorized live browser tool is available in this chat. Do not change production to bypass missing acceptance evidence.

## Release order (only after gates pass and owner authorizes)

1. Recheck current production SQL signatures/grants, migration compatibility, actual isolated schema and security. Reuse existing verified backup/rollback infrastructure; no repeat vault migration, new keys, schedule change or production exports required as part of this candidate work. Visually verify the published Backup Management Center using authorized browser.
2. Sales Tracker database: install reviewed `supabase/unified-importer-2-stock-safety.sql` from pinned Workspace candidate after verifying existing durable import-plan/reference writers. Verify `branchline_unified_inventory_v2_capability()` with admin session; do not submit business test rows to production.
3. Branchline/PTG database: install `supabase/memo-type-identity-candidate.sql` before `supabase/unified-memo-receipts-candidate.sql`; install `supabase/official-catalog-receipts-candidate.sql`. Preserve existing rows, unique keys and grants. Confirm service-only capabilities and type-aware identity. Validate actual edge authentication and role isolation.
4. Publish matching `ptg-products` and `ptg-memos` Edge Functions, verifying capability routes before making the new client available. Do not activate reviewed catalog writes or batch writes until both backends and candidate UI are accepted. Production flags remain release-managed, not CI-managed.
5. Publish Workspace parser and launcher from pinned candidate first, verify shared parser capability and asset path; publish Branchline app only after dependencies are available. Technical app IDs and routes stay unchanged. All six applications retain their existing access model.
6. On authorized production acceptance, perform non-mutating smoke checks of navigation, session, role isolation, current inventory search/serial scope, price search and existing projects. If any validation fails, disable reviewed import write flags, stop publishing, and use forward-compatible code rollback. Never roll back business data or overwrite newer transactions with an older snapshot.

## Rollback contract

A rollback restores application code only to the last compatible baseline; preserves transaction history, inventory events, customers, accounts, saved projects, new memo rows and server receipts. Keep protective inventory and type-aware memo writers rather than reintroduce destructive metadata rewrites or memo collisions. Rehearse with isolated copies and verify older clients can still read all retained records. If code rollback cannot safely preserve typed memo display, disable writes and use a forward correction instead. Never drop receipt tables or delete business data to make an old client work. Production deployment is not authorized by this document.
