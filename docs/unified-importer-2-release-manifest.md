# Unified Importer 2.0 — consolidated release candidate manifest

**State: HOLD — not authorized for deployment.** December 10, 2026 (PHT).
Scope: Branchline Workspace launcher + Sales Tracker shared importer, Branchline application (formerly PTG), Data Desk and its existing studio integrations. P&L remains deferred. No backup infrastructure reconfiguration.

## Pinned code and production baselines

| Repository | Existing production branch / commit | Candidate PR / validated application source |
| --- | --- | --- |
| kzamora19/branchline | main / 4d1b2ddedd9a10be7489db1be81362f18f5e9c2e | [draft #130](https://github.com/kzamora19/branchline/pull/130), code baseline 3f6048bb2ba1a1919bd02d28414c99fcd35a6df6 (latest documentation-only updates do not change parser code) |
| kzamora19/first-megasaver-ptg | migration/github-pages / 548a6e63b2f76ba2614cedfc64b733738cbadc49 | [draft #119](https://github.com/kzamora19/first-megasaver-ptg/pull/119), f3ee704ffeb64d04489d41785136c3e3c361e7d1 (latest evidence-table/browser candidate; verify all checks before release) |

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

## December 10 additional safety and catalog repair requirements
- Browser reload recovery with actual pinned Workspace parser and synthetic services passed on application revision 322b2256330a91d16c91c42ed53fbd81282d9f65. Actual Subdealer and named-promotion writer integration and explicit regular/kiosk format search passed on disposable PostgreSQL. Default offer ranking remains unchanged. Install `supabase/memo-format-search-candidate.sql` and `supabase/memo-classification-evidence-candidate.sql` in the Branchline/PTG backend before publishing its new client. The first exposes a service-only format filter; the second returns classification evidence only, no prices or restricted memos.
- Read-only Sales Tracker audit found all four branches each have 11,001 active products, 2,679 missing brand, 2,793 missing category and 3,315 missing subcategory; fields overlap. Current shared workbook evidence matches 257 missing-brand barcodes and 257 missing-category barcodes, and 889 distinct incomplete barcodes overall before checking branch-specific compatibility or explicit subcategory availability. No repair writes were made. Existing memo classifications alone cannot certify all incomplete products.
- The actual production `inventory_products_sync_statement` trigger rewrites historical sales metadata and inserts stock rows when products are changed. Earlier isolated stock tests did not include this trigger. The revised stock-safety SQL preserves the trigger for ordinary paths but opts out for protected stock/catalog writers and the new missing-classification writer using a function-local setting. New disposable tests include actual trigger and brand-normalization definitions. Updated stock/scale/repair CI passed on 8bde2bdca28d461f0c4386470b277bc2092197a2. Explicit catalog writer protection added afterward; verify final CI. Do not restore the old sync behavior on rollback of these protected operations.
- New Data Desk route `?mode=classification-repair` reviews already-imported shared regular/kiosk workbook metadata by barcode and latest effective date. Requires both verified administrator sessions and the protected Sales capability. No new products, price changes, restricted prices, history edits or inventory changes. Conflict or missing evidence remains unchanged; subcategory requires compatible explicit Product Master evidence. Commit in bounded 200-barcode receipt parts after confirmation. Reload can rescan unresolved fields, but prior counts must be reconciled from server receipts if a response was lost. Review and rerun after new memo imports; do not auto-publish classification changes without review.
- No auto-pruning or source deletion enabled by the candidate. Read-only audit found a legacy pruning routine without a 60-day cutoff and no current public database function reference or pg_cron schema; external invocation was not verified. Retain existing offers until an independent reviewed replacement/retention policy is verified. No backup configuration changes.
- Remaining gates: authentic original-file review with fresh inventory context, six-app authenticated acceptance and live Backup Management Center visual verification. The previously uploaded quantity report predates the current Santiago snapshot; use it for dry-run only, not a live replacement. No production deployment authorized.

- Workbook classification repair now supports category-only forecast evidence with the new server capability. Re-pin both PR heads and check latest synthetic database/browser workflows; verify original-file review with current catalog. The previous 16 workflow passes applied to revisions bc521dd66ca4cd6462140d3eb7ee15b11da741d1 / 597799b5e3a6cada470178495d62166ce5ba3d50, not subsequent commits. Keep the release on HOLD.

## Final acceptance evidence — updated December 10
Latest fully green code pair before the evidence-table UI/test addition:
- Workspace `3f6048bb2ba1a1919bd02d28414c99fcd35a6df6`: 9/9 PR workflows completed successfully; [inventory, classification and actual-trigger safety tests](https://github.com/kzamora19/branchline/actions/runs/48457772596), [rollback protection](https://github.com/kzamora19/branchline/actions/runs/48457772589), [persistent integration](https://github.com/kzamora19/branchline/actions/runs/48457772602).
- Application `38dbbfb04ea5b0faa99d164b211a16fad4243a57`: 7/7 PR workflows completed successfully; [full browser/build/print/recovery preflight](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48457816614), [actual memo writer/format/classification evidence tests](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48457816571), [catalog receipts](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48457816560).
- New application head `f3ee704ffeb64d04489d41785136c3e3c361e7d1` adds a searchable, paginated original-file classification evidence table and a browser test with intercepted synthetic Sales Tracker administrator/manager permissions, category-only forecast preview and receipt publication. [Latest preflight](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48458238850) was initiated; verify its final conclusion and all other checks. Do not carry forward earlier green status to changed code without rerunning checks.
- No original files, real customer data, real serials, credentials or restricted prices are published to CI. Synthetic auth and RPC responses prove UI behavior, not authenticated production permission.

### Required manual acceptance after isolated candidate availability
Use authorized System Admin and Sales Tracker dealer administrator sessions; for role-bound checks use a branch manager and restricted user. Do not activate candidate production write flags solely to conduct these checks. Record candidate commit, role, action, result and screenshot with sensitive data masked. No original sample should be published as live inventory if older than the current branch snapshot.
| Gate | Pass evidence |
|---|---|
| Workspace and Branchline | Official launcher, branding, existing routes, session switching; no header flicker or lost app state. |
| Unified original-file intake | Select the 20 original files; verify six detected formats, supported PDF route separation, regular/kiosk identity, barcode continuations, 66 location references, and Santiago-only paired live eligibility. Review only; do not replace stock with old samples. |
| Sales Tracker | Classification repair dry-run reports eligible fields and visible evidence; existing curated values and all transactions remain unchanged. Compare source barcode/category, then check branch-specific stock and serial permissions. |
| MegaFrame Studio | Open an existing project and confirm preserved overlays; do not overwrite project. |
| MegaFlyer Studio | Open existing project and verify product lookup/photo and export without persisting a test project. |
| MegaPost Studio | Open existing project and check promo period, price, image and export; verify role-appropriate price visibility. |
| Data Desk | Verify original-file classification evidence search, preview counts, conflicting source warnings, no writes until confirmation, individual fallback links and same-request recovery. |
| Backup Management Center | Authorized read-only visual inspection of the published page, existing vault/runner health and controls; do not initiate backup/restore or change schedule. |
| Rollback | Verify previous compatible application code against isolated records with typed memo IDs, classification and stock receipts; retain protected SQL and newer transactions. |

No code deployment, data repair, backup rerun or configuration changes authorized by this record. Manual authenticated acceptance and live Backup Management Center visual inspection remain open; the release status is HOLD.

## Consolidated candidate handoff — December 10, 2026 (PHT)

| Component | Reviewed candidate | GitHub Actions |
| --- | --- | --- |
| Workspace and Sales Tracker | `d8e9edc875c766407ac2851b3bc4c6d7633ac036` | 9 of 9 workflows passed, including [paired integration](https://github.com/kzamora19/branchline/actions/runs/48458588731) |
| Branchline application and Data Desk | `f3ee704ffeb64d04489d41785136c3e3c361e7d1` | 7 of 7 workflows passed, including [browser preflight](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48458238850) and [disposable memo database](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48458238796) |

[Forward rollback preparation](https://github.com/kzamora19/branchline/actions/runs/48458589108) passed on the Workspace candidate. It constructs rollback Git objects using fixture repositories. Final rollback acceptance requires both baseline clients to run against isolated records written under the candidate and confirmation that sales, inventory, customer records, projects, typed memos and receipts remain readable after cutback.

The published Workspace displayed release 2026.12.08.7. Its Data Desk displayed the sign-in screen. The Backup Management Center visual check is pending authorized access. Supabase accepted a resume request for Branchline Unified Integration Staging. The Backup Vault was left untouched. Staging still needs a verified candidate frontend and backend mapping, authorized role sessions, and an approved data fixture before authenticated acceptance can be recorded.

**Release disposition: HOLD.** Keep both PRs paired. The original-source review, six-app authenticated acceptance, backup visual review and isolated retained-record rollback remain open. A documentation-only update to this manifest does not alter the reviewed executable revisions above.

## Hosted staging follow-up — December 10, 2026 (PHT)

- Integration Staging is active and accessible. All nine Workspace checks passed again on the preceding documentation update. No production or Backup Vault operations were performed.
- Five Branchline candidate SQL units compiled together on hosted staging in a rolled-back transaction. Memo and catalog receipt entry points permitted the service role and denied the authenticated database role.
- Using a synthetic staging identity and app session inside a rolled-back transaction, the staging writer preserved same-number regular and kiosk memos in both import orders, kept the regular price intact after kiosk replacement, and returned the same receipt on replay. A separate read verified staging returned to zero memos, one original Auth user and no candidate receipt table. This was database-level coverage with a synthetic session.
- Rollback compatibility finding: the existing staging search RPC accepted the new typed rows, but a regular-only lookup returned a kiosk offer for the tested barcode. The original regular row and price were still present. A cutback to a client using that search path must remain gated until the exact production baseline is tested and regular-only behavior is verified. Keep the candidate protection in place and use a forward correction if cutback would make regular pricing unavailable or misleading.
- Hosted staging currently has the Branchline/PTG schema, an empty memo and product catalog, and lacks the Sales Tracker inventory and durable-plan schema. The authorized original-file review, six-app browser acceptance, live Backup Management Center visual check and complete retained-record rehearsal are pending. The paired release remains on HOLD.

## Regular-only pricing correction — December 10, 2026 (PHT)

- Application candidate `02819dcc8297f826b042a7099e31454c4e6d6b54` routes implicit regular-only searches through the existing typed, service-only search RPC with `MEMO_LIST`. Explicit kiosk searches, default search and the restricted Subdealer route retain their existing routing. All seven Application workflows passed on this revision.
- Workspace candidate `30d2121fee7a08646428103aa96b863eb0298a42` pairs its cross-app workflow with the corrected Application revision. Verify the latest paired CI conclusion before release.
- The pinned former production Edge Function sends regular-only requests to the older untyped RPC. The checked-in filter excludes named/PDF promotions but does not check the workbook format. Staging reproduced a kiosk result through that path. Retain the corrected pricing Edge Function and typed SQL during any client rollback. A cutback of the pricing backend itself remains unverified.
- The follow-up hosted SQL probe hit an expired connector confirmation. Disposable typed-search CI and the prior staging memo/receipt checks are separate evidence. Hosted browser acceptance and the complete retained-record rollback remain open.

## Hosted pricing verification and Studio rehearsal

- A transaction in hosted Integration Staging used synthetic overlapping workbook records to run the candidate writer, durable receipt replay, and the exact typed search arguments selected by the corrected Edge route. The regular-only result was `MEMO_LIST` with its original cash price; explicit kiosk search returned `KIOSK_MEMO_LIST`. A separate read after rollback found zero memos, one original Auth user, and no candidate receipt table.
- The [paired cross-app workflow](https://github.com/kzamora19/branchline/actions/runs/48464564125) and all eight other Workspace workflows passed on `ebfb946d74be3c57fca343cd942752b8a7417ffb`.
- Application revision `efce7331f963cc7675de4efea0d9c0212265a3af` adds the Unified Importer candidate branch to the existing [isolated Studio Auth and project recovery workflow](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48476409623). This is a workflow-only change to the reviewed pricing revision. It builds private candidate and baseline editor packages inside CI and runs actual loopback Auth and API services with synthetic data. It does not write to production, hosted staging, or backup systems.

- The isolated Studio Auth and project recovery workflow passed. It covered real local sign-in, complete MegaFrame and MegaFlyer protected editor packages, their pinned baseline readers recovering candidate-written projects, and MegaPost cross-session revision recovery. It used generated accounts and isolated records. It did not rehearse Sales Tracker customer and transaction reads against a hosted candidate, or the hosted six-app launch flow.
- The published Sales Tracker rejected the browser sign-in. Live Backup Management Center visual verification remains pending a successful administrator sign-in. Original-file candidate review, hosted six-app acceptance, and the remaining Sales Tracker retained-record rollback gate are open. The consolidated candidate remains on HOLD.

## Sales Tracker retained-record rehearsal

The [disposable Sales Tracker database rehearsal](https://github.com/kzamora19/branchline/actions/runs/48479942523) passed on Workspace test revision `e68141846ae84b7ede46148dab8627b7df2ab8e6`. It imported inventory through the candidate durable plan, recorded a subsequent sale using the existing sale writer, and checked the previous Sales transaction read and the customer-suggestions RPC from the pinned production source. Both reads recovered the new transaction or customer address in the authorized branch and excluded the record in a different branch. The new sale line and stock deduction were retained. This was a database compatibility rehearsal with an isolated fixture, not a hosted browser rollback.

The published Sales Tracker tab still showed invalid login credentials when rechecked. Administrator authentication remains required for the live Backup Management Center visual check. The original-file candidate review and hosted six-app acceptance still need an authenticated candidate environment with the expected catalog and app mappings. The release remains on HOLD.

## Original-file parser and inventory preview acceptance

Read all 20 original files locally using the pinned candidate parsers and the applications' exact SheetJS 0.20.3, SheetJS 0.18.5 and PDF.js 4.10.38 versions. The harness ran in Node with the package URLs mapped to local copies and printed aggregate counts only. No source files, source rows, prices or serial numbers were uploaded to GitHub or written to any destination.

| Source | Verified outcome |
| --- | --- |
| 9 forecast workbooks | 18,176 parsed product rows with no parser errors. |
| 5 regular memos and 1 kiosk memo | 379 regular and 38 kiosk rows. The format-specific parser distinguished the same printed memo number in both formats. All six had an identity, a period, positive required prices and no within-file duplicate barcodes. |
| 3 Subdealer PDFs | 21, 26 and 29 extracted rows matched the expected counts. No parser issues. PDF.js logged font warnings and still extracted all expected rows. |
| Quantity and serialized inventory pair | 8,330 catalog rows, 66 location references, five confirmed continuation rows, and Santiago as the sole proposed live replacement. Santiago preview had 834 positive products, 3,395 units and 1,615 serialized entries. Unconfirmed continuation rows and mismatched snapshot cutoffs were blocked. |

The inventory preview used the four official branch identities, explicit blank-as-zero handling for this report, and a shared cutoff confirmed in the harness. It ran with an empty known-stock/catalog context, so the live known-serialized, catalog precedence and destination authorization checks remain open. Hosted browser acceptance still requires an authenticated candidate environment; the published Sales Tracker session still showed invalid credentials. No deployment or backup change. The release remains on HOLD.

A follow-up read-only Sales Tracker query retrieved the four official branch mappings, the latest Santiago snapshot timestamp and 687 current serialized barcode flags. Re-running the exact original inventory pair with that context still passed. Every positive source barcode flagged as serialized had serial coverage, and the original December 9 23:00:54 PHT quantity cutoff was later than the latest snapshot observed in this query (December 9 16:03:06 PHT). This observation applies to the December 9 original pair and is not a release authorization or a substitute for a fresh cutoff check at write time.

Candidate classification review over the original forecast and workbook memo sources prepared 6,135 barcode evidence rows with zero classification warnings. That figure is source evidence, not a count of products eligible for a repair in the current catalog. Current catalog precedence and role-gated destination behavior still require authenticated candidate review. The live Backup Management Center check still requires administrator sign-in. Production records and backup configurations were untouched.

## Current catalog and backup metadata review

The candidate's classification precedence and eligibility predicates were applied in read-only transactions to the current Sales Tracker catalog for the four official branches. All 6,135 source barcodes normalized uniquely. They matched 23,988 active branch-catalog rows. Existing classifications made 32 rows incompatible with the supplied evidence. 864 branch-catalog rows had an eligible missing field, including 84 brand, 684 category and 736 subcategory fields. Multiple eligible fields can occur on the same row. This tested the SQL matching and precedence rules without issuing an update or claiming authenticated role acceptance.

A read-only check of Backup Management Center metadata found four tracked sources, an existing schedule and a current runner heartbeat. The latest recorded run was successful and included all four sources. No backup or restore was requested. The published Backup Management Center still needs a successful authorized browser session for its visual acceptance check.

Hosted preview inventory: a protected Studio acceptance deployment exists separately. The Branchline Application Vercel project has no preview for the candidate SHA and no candidate-branch staging environment variables. Workspace has no linked Vercel preview. The active Supabase integration staging project lacks the Sales Tracker schema and durable import plan. There is no verified hosted environment in which this pair can exercise all six apps with isolated data. Do not point candidate routes at production to fill this gap. Both PRs remain draft and the consolidated release remains on HOLD.

## Live Backup Management Center visual acceptance

Passed on December 10, 2026 (PHT) using the authorized Sales Tracker administrator session. Opened System Maintenance from the published Workspace and inspected Backup & Recovery, destination status, runner state, the schedule and maintenance controls. The page reported 4 of 4 projects verified within policy, checksum verification for each displayed project, matching capture reports for both destinations, and a connected private runner. The next scheduled complete set was displayed as December 13 at 1:00 AM PHT.

The UI reported the secondary Supabase Backup Vault at 602 of 668 MiB (90%), above its 80% capacity warning threshold. No backup or restore was requested, and no schedule, retention, vault or other production configuration changed during inspection. The separate authenticated six-app candidate acceptance remains open because the isolated staging Sales Tracker schema and candidate preview are unavailable. The consolidated release remains on HOLD for that gate.

## Full disposable transaction restore matrix

The [complete Sales Tracker restore and client cutback workflow](https://github.com/kzamora19/branchline/actions/runs/48498065917) passed on PostgreSQL 16 and 17 for Workspace revision `aff0e3445d7123ecbb2242f2961abf5fb7dd4164`. Both jobs created disposable backups, restored into separate disposable databases, compared the restored transaction records, replayed durable receipts, and verified post-upgrade record retention under the legacy client contract. The candidate application remains pinned at `efce7331f963cc7675de4efea0d9c0212265a3af`.

Live Backup Management Center acceptance has passed. The only open release gate is authenticated hosted six-app acceptance. A fresh staging metadata read confirmed the pricing schema exists while the isolated Sales Tracker sales, inventory and import-plan schemas are missing. The earlier isolated cross-app, real Studio Auth and database runs do not certify the missing hosted path. No production or backup settings changed.

## Six-app launch coverage in isolated CI

The [Workspace browser check](https://github.com/kzamora19/branchline/actions/runs/48500795947) passed with all six launch routes. The added checks opened the real Data Desk as a synthetic system administrator, reached the original-source picker, confirmed the Sales Tracker route required its own sign-in, and verified the Data Desk state could remain mounted across application switches. The earlier checks exercised PTG, MegaPost, MegaFrame and MegaFlyer launch behavior and rejected a revoked session. The suite blocks unhandled requests to external services.

These checks used isolated services and a Sales Tracker sign-in gate. They do not demonstrate six authenticated applications against the hosted candidate. The formal hosted acceptance remains open because staging lacks the Sales Tracker backend and the paired hosted preview. Both PRs remain draft and no production or backup changes were made.

## Sales Tracker browser authentication in isolated CI

The [six-app browser workflow](https://github.com/kzamora19/branchline/actions/runs/48508981301) passed on Workspace test revision `1c2301108a4a48204c9e2e4ec2cd6ed6f650fdb9`. The actual Sales Tracker login screen signed a newly generated disposable user into real Supabase Auth. PostgREST served that user's profile through a row-level policy, and the Workspace displayed the verified Sales Tracker administrator identity. The test then returned to the mounted Data Desk. The runner removed the disposable services and test account with no backup.

Sales Tracker business endpoints and the other apps' backend responses in this particular run were fixtures. The separate real Studio Auth and transaction recovery suites provide their own evidence. The required hosted six-app acceptance remains open while the staging environment lacks the Sales Tracker backend and paired preview. No production or backup settings changed.

## Hosted Integration Staging pricing acceptance

The Branchline Application pricing backend is now installed in the dedicated Integration Staging project only. The five candidate SQL units are registered there and both Edge Functions are active, with the existing JWT verification settings preserved. Application revision `1e3e51919f7406f890065583e4efda55da6ea0fc` removes the production Sales Tracker fallback from nonproduction stock lookups and permits an explicitly configured Sales Tracker backend. The paired Workspace workflow pins that revision.

Actual Supabase sign-in and authenticated Edge requests passed on hosted staging with temporary System Admin and Branch User accounts. The checks verified regular and explicit kiosk workbook pricing for the same barcode, denial of Subdealer access for the restricted account, omission of that account's cash price, rejection of a mismatched app session, and an expected 503 when stock lookup had no isolated Sales Tracker backend. A follow-up query confirmed zero test users, sessions or memo rows remained. No original files were uploaded to staging.

All eight Application workflows passed. The [paired Workspace browser workflow](https://github.com/kzamora19/branchline/actions/runs/48510821720) passed on retry after the first job failed during disposable Supabase startup. No production system or backup configuration was changed. The remaining gate is the hosted browser test of all six apps together. Integration Staging now has the verified pricing backend, while the isolated Sales Tracker backend and paired hosted frontends remain unavailable. Release remains on HOLD.


## Current-head and hosted-environment recheck — December 10, 2026 (PHT)

**HOLD — hosted six-app acceptance not executed.**

- Workspace PR #130: open draft, unmerged, mergeable. Reviewed head `12523f852ff9c2188b149ce0be3628a7b3eb9354`; all 9 PR-triggered workflows passed, including [candidate](https://github.com/kzamora19/branchline/actions/runs/48512150426), [integration](https://github.com/kzamora19/branchline/actions/runs/48512150441) and [rollback preparation](https://github.com/kzamora19/branchline/actions/runs/48512150432).
- Application PR #119: open draft, unmerged, mergeable. Reviewed head `1e3e51919f7406f890065583e4efda55da6ea0fc`; all 7 PR-triggered workflows returned at this SHA passed, including [build](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48510728416), [memo receipts](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48510728283) and [catalog receipts](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48510728258). The count is specifically PR-triggered workflows, not the historical eight-workflow total.
- Prior isolated rollback, original-file review, catalog dry-run, hosted pricing authentication and live Backup Management Center inspection evidence retained. No new role sessions were exercised in this recheck.
- Integration Staging `rlfdvmiqkbitetatxkju` is ACTIVE_HEALTHY; migration `20261210090323 unified_importer_2_pr119_staging_schema` is listed, ptg-products v8 and ptg-memos v5 are active, and the public table inventory lacks the Sales Tracker sales/inventory/durable-plan schema. All connected Supabase project lists were inspected; no separate Sales Tracker staging project was found, and the production Sales Tracker branch listing returned no branches. The staging organization is Free with two active projects, including the protected Backup Vault. Do not pause, repurpose or alter either to obtain capacity.
- Vercel inventory: no Workspace project found; no deployment for the pinned Application SHA. Existing Studio acceptance deployment `dpl_AiNG6ibDtoTGUzr64CMCuqPRZs8V` is not a verified paired candidate. No preview published in this recheck because the required isolated backend and complete routing verification are missing.
- Open prerequisites: owner-designated separate hosted Sales Tracker staging project or approved provisioning/cost decision; authorized schema-only export (including RLS, grants, RPCs, triggers and required non-secret auth configuration); disposable role accounts and Studio project fixtures, isolated endpoint mapping, protected paired previews, original source files available to the browser runner for preview only, and an authorized browser execution environment or equivalent hosted Playwright runner. The test roles remain System Admin, Sales Tracker dealer administrator, branch manager and restricted user as specified above.
- All six hosted browser results are NOT RUN; do not infer pass from isolated CI. Production databases, applications and Backup Vault were not modified. No new resources or costs incurred, no merge, no deployment. This update is documentation only; recheck the new Workspace head and workflow results before release authorization.
