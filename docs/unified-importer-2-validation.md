# Unified Importer 2.0 — consolidated release checklist

Status: in development; no production merge or deployment authorized.
Baseline: Branchline main 4d1b2ddedd9a10be7489db1be81362f18f5e9c2e; PTG production migration/github-pages 548a6e63b2f76ba2614cedfc64b733738cbadc49.
The following is a reconstructed 28-step checklist based on the recovered Dec 8 architecture and owner instructions, not a verbatim copy of the earlier numbered list. Check off only against evidence.

- [x] 1. Verify production branches, GitHub write permissions, current commits, existing CI and recent merges.
- [ ] 2. Inventory every existing importer, its supported formats, permissions, destination and source precedence; include the Dec 8 fixes.
- [ ] 3. Reconcile current contracts and authoritative source matrix: barcode, memo validity, quantity snapshots, serialized inventory, invoice identities, classifications and branch scope.
- [ ] 4. Rebrand PTG user-facing surfaces as Branchline while retaining repository paths, app identifiers, authentication, URLs, cache compatibility and Price Tag Generator as a feature.
- [ ] 5. Retain Branchline Workspace launcher, persistent sessions, mobile navigation and six application entries.
- [ ] 6. Make Data Desk the primary import gateway while keeping every existing individual importer accessible.
- [ ] 7. Classify original Excel/CSV/PDF/JSON sources; unsupported inputs must fail closed, not be silently dropped. JSON schema/route support requires explicit validation.
- [ ] 8. Consolidate multiple files and worksheets; preserve barcodes, continuation rows, source evidence and explicit zero values.
- [ ] 9. Build an authoritative-source precedence and effective-date review, including historical sale-line preservation and memo conflicts.
- [ ] 10. Add complete destination, scope, row count and conflict previews; block ambiguous sources until corrected.
- [ ] 11. Route global catalog additions and explicit corrections separately; default new Sales Tracker items to Unclassified and retain existing names/classifications.
- [ ] 12. Integrate regular, kiosk, subdealer and promotion PDF memo routes through their existing validated writers; no invented dates or guessed prices.
- [ ] 13. Route quantity-only reports to Branchline reference quantities for all source locations, including non-Sales-Tracker locations.
- [ ] 14. Route paired serial and quantity files to live inventory only for explicitly covered branches, with complete coverage checks and zero-row exclusion; preserve other branches and serial access.
- [ ] 15. Integrate Sales Tracker catalog, sales history and Daily Monitoring using existing authorized writers; no historical rewrites.
- [ ] 16. Verify promotions and product lookup in MegaFrame, MegaFlyer and MegaPost without overwriting saved projects.
- [ ] 17. Use stable content digests, actor/dealer scope, ordered receipts and idempotent server-backed Sales Tracker recovery; reconcile uncertain responses without blind replay.
- [ ] 18. Integrate Branchline destination receipts and safe resume across partial cross-app failures; never claim atomicity across databases.
- [ ] 19. Provide per-destination audit trail, receipts, review/export and import history; redact credentials and customer data from client journals.
- [ ] 20. Retain source retention policy and secure access; do not delete authoritative missing-in-newer records.
- [ ] 21. Optimize parsing, bounded write batches, stock lookup and responsiveness against large reports.
- [ ] 22. Verify role boundaries and actor changes before each write; retain current SSO and branch permissions.
- [ ] 23. Verify final published Backup Management Center visually; preserve completed backup migration, schedules, egress limits and runner.
- [ ] 24. Run isolated synthetic parser, source-precedence, malformed input, partial coverage, timeout, replay and rollback tests.
- [ ] 25. Run cross-repository integration and authenticated acceptance using isolated fixtures, never production import writes.
- [ ] 26. Regression-test all six apps, desktop/mobile, PWA/offline, queue, printing, stock filtering, serial views, saved projects, and existing importers.
- [ ] 27. Prepare one coordinated release manifest, pinned revisions and forward-compatible rollback plan preserving records created after deployment; final acceptance before release.
- [ ] 28. Obtain owner production release authorization, deploy the coordinated release, verify hosted versions and visual/functional acceptance. No merge until authorized.

## Guardrails
No production data changes, destructive migrations, live imports, backup migration repetitions or automatic merges in candidate development. Existing production backup infrastructure is excluded from redevelopment. Old open validation PRs are not automatically merged. Keep P&L deferred. Quantity regression fixture: 8,321 product rows, 67 locations, five continuations, Santiago 836 live rows / 3,449 units / 1,652 serials; other branches untouched without their own serial reports. Confirm actual source file counts if fixtures are available.

## Evidence
- Main application checks: https://github.com/kzamora19/branchline/actions/runs/48323094133
- Pages deployment: https://github.com/kzamora19/branchline/actions/runs/48323086557
- Backup PR: https://github.com/kzamora19/branchline/pull/128
- Existing PTG fixes: https://github.com/kzamora19/first-megasaver-ptg/pull/116 ; /pull/117 ; /pull/118
- Data Desk already dynamically loads Sales Tracker's unified engine, but its direct writer does not use the durable plan receipts. This is a release blocker.

## Candidate implementation audit — Dec 9, 2026
- Branchline Workspace draft PR #130: https://github.com/kzamora19/branchline/pull/130 (launcher branding; persistent app IDs and URLs unchanged). Initial PR application hub and persistent cross-app integration checks passed: https://github.com/kzamora19/branchline/actions/runs/48325263766 and https://github.com/kzamora19/branchline/actions/runs/48325263737.
- Former PTG application draft PR #119: https://github.com/kzamora19/first-megasaver-ptg/pull/119 (actual production branch migration/github-pages, not main). Candidate rebrands desktop/mobile labels, metadata and PWA display names while retaining installation IDs, routes and existing logo assets. Data Desk Sales Tracker import now routes through the existing branchline_begin_import_plan and branchline_import_plan_step APIs, rechecks authorization and scope, and refuses direct writes if recovery support is missing. Unit tests and browser regression expectations added. Candidate CI must pass for the latest revision before acceptance.
- Existing stock search code: mode=codes uses the dealer's positive MACSBE reference quantities, falling back to all linked branches only when reference quantities are absent; serial access remains separately scoped. Source-code verification is not an authenticated live acceptance result.
- Important remaining integration gap: unified-import.mjs still requires mapping every detected inventory location and paired reports for each selected location, unlike the newer branch-inventory-import.mjs adapter. The latter handles report continuations, multiple serial reports, uncovered locations, new catalog additions, and nonzero live payloads. Reuse that validated adapter in the central route; do not assume the existing Data Desk general inventory writer already has these protections.
- Branchline catalog/memo and quantity publication still need their own verified server receipts and cross-destination reconciliation. Data Desk Sales Tracker receipt integration alone does not guarantee safe cross-database resumption. Retain explicit review, no blind replay and no automatic republishing of an earlier snapshot.
- Promotion PDF and Subdealer routes, catalog review and location quantity tools already exist as distinct Data Desk routes. Do not remove them; complete common intake and explicit destination routing without rewriting the existing price/memo semantics.
- Backup Management Center final visual acceptance requires a real authorized browser view. Production Pages deployment and CI passed, but visual acceptance has not been observed.
- Earlier local Git clone in the execution environment failed DNS resolution. Use GitHub branch/commit evidence and candidate CI; do not represent pending builds or unrun authenticated acceptance as passed.

## Second development cycle: central inventory and cross-destination recovery
- The read-only Sales Tracker production function audit confirmed both inventory writers still upsert existing catalog metadata and explicitly update historical sale-line metadata. No production SQL was executed other than SELECT. Candidate `supabase/unified-importer-2-stock-safety.sql` replaces only the two writer bodies (existing signatures and permissions retained), adds an insert-only catalog RPC, extends the existing durable ledger with catalog additions and reference quantities, and exposes a versioned capability check. It is **not installed** in production.
- Safe central inventory intake: one complete original quantity file, optional paired serialized reports, explicit confirmation of detected blank-barcode continuations, automatic verified branch identity, all report locations for reference quantities, skip live branches with no serial coverage, positive-only live stock rows, catalog batches of 200, and distinct destination confirmation.
- Existing legacy stock paths remain available. Their catalog-addition option now requires the insert-only backend. The older unified stock path also omits zeros when positive rows are present.
- Candidate Data Desk uses the same receipt ledger for its stock, quantity-reference, catalog-addition, historical sales and daily-monitoring writes. Explicitly reviewed Branchline catalog corrections use existing 25-row receipt parts. Non-receipted memo duplicates are marked skipped and require manual source comparison; uncertain memo writes must not be automatically replayed.
- Evidence at Sales Tracker commit 5fd0d4879a7409c89916ab6a6e9f511e665eade2: https://github.com/kzamora19/branchline/actions/runs/48327964087 passed parser + disposable PostgreSQL tests, including 8,321-item/836-positive-row synthetic report, reference receipts, pre-existing catalog and historical-sale preservation. https://github.com/kzamora19/branchline/actions/runs/48327964055 passed multi-location regression. Subsequent changes require fresh validation.
- Paired application candidate commit e554461ed2275846c712d47be47f1487f7e560e7 includes central route and explicit receipt reconciliation. Check its latest build and unit test status before any release.
- Do not treat existing separate Promotion PDF/Subdealer routes as fully consolidated source intake. These are retained and linked from the central screen; shared upload/routing and end-to-end memo receipt verification remain outstanding.
- No production schema application, credential changes, release stamping or deployment has been performed.

### Release gates and dependency order
1. Confirm actual production writer definitions still match the reviewed baseline and current schema/permissions. Review new SQL against actual isolated schema including triggers, RLS and business side effects. Never run fixture scripts against production.
2. Verify all candidate checks on both pinned heads, including database regression and browser acceptance across six applications. Verify read-only hosted Backup Management Center visually using an authorized browser. Verify larger all-location reports within authenticated statement timeout and egress budgets; synthetic parser performance alone does not establish database throughput.
3. Confirm each import operation's source authority, memo collision/revision handling, receipt behavior after refresh and account changes. Establish explicit date and retention behavior. Do not treat skipped memo duplicates as matching contents.
4. Prepare pinned release manifest and backup/restore readiness verification using existing infrastructure. Keep backup migrations, schedules and credentials unchanged.
5. Only with owner release authorization: install the additive/compatible stock safety SQL first, verify capability without writing business data, publish Sales Tracker shared parser and launcher, publish Branchline application after parser endpoint verification. Keep existing routes and application IDs. Do not merge the application candidate first because it fails closed if the parser/backend is unavailable.
6. Rollback is code-only forward-compatible cutback: preserve database records and durable receipts, and retain the protective insert-only SQL. Do not restore old snapshots over newer sales or reintroduce historical metadata rewrites.

### Additional verified production prerequisites
- Read-only comparison of both production inventory writer definitions with the fixture confirmed exact normalized matches. The isolated stock safety tests use the real deployed writer bodies as the starting point.
- The Branchline/PTG production database does **not** currently contain `public.ptg_reviewed_catalog_receipt(uuid,uuid,text,jsonb)` or `ptg_recovery_private.catalog_receipts`. Do not publish receipt-dependent catalog writes before installing and verifying `supabase/official-catalog-receipts-candidate.sql` from the application repository. The candidate also requires its new service-only `ptg_catalog_receipt_capability()` RPC, matching Edge Function release, and reviewed-catalog-writes feature flag enabled only after validation. Candidate app commit eb55556e67420e1eb4e1a090eb9ad975f7e72b11 adds a fail-closed check **before** any mixed-batch mutation and enables disposable PostgreSQL receipt CI on the draft PR.
- Prior application revision 70ada7d85d727d230d72a941cb07a1e63594dae1 passed the full PTG price preflight including TypeScript, build, seven real print layouts and MegaPost editor/export: https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48327651365. Latest revisions require their own checks.
- During the coordinated release, install and verify both compatible receipt SQL units and the Branchline product Edge Function capability before the new client is published. Do not enable a flag or deploy an Edge Function during candidate development. No database modifications were made during the read-only audit.

## Third development cycle — mixed file intake and memo receipt recovery
- Candidate application PR #119 now starts with a common Excel/CSV/PDF source picker, SHA-256 duplicate detection, explicit PDF route confirmation and specialized destination reviews. Restricted memo identifiers and header hints are blocked from shared promotion extraction. Individual workbook, promotion and Subdealer routes remain available. This is a common intake with **separate confirmed publication flows**, not an atomic cross-database batch. JSON and unsupported inputs are rejected explicitly; no JSON importer is claimed.
- Candidate `supabase/unified-memo-receipts-candidate.sql` introduces a service-role-only, System Admin session-verified receipt transaction for SKIP-only regular/kiosk, restricted Subdealer and named promotion PDF imports. It delegates to the existing production writer signatures, stores hashes and count summaries only, and adds a preflight Edge Function route. No live schema changes. Candidate centralized Subdealer route does not offer REPLACE; the individual revision importer remains available. Duplicate memo identifier SKIP does not prove matching contents.
- Memo receipt contract tests passed on disposable PostgreSQL at application revision 33452fd8089bc81e3d5b771ec507632c2426ae71: https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48330345578. These use synthetic writer contracts; actual production-writer integration, timeout, and audit trigger behavior still require isolated verification. The earlier mixed source intake revision 567d7a4b455bbfbf7e3bd571dbdefc6f7377f10f passed complete price preflight: https://github.com/kzamora19/first-megasaver-ptg/actions/runs/48329805458.
- Updated application candidate 15b7271dc65b98da00a6dfc4904b0205062d48a7 adds explicit recovery for confirmed receipt routes, preserves the original fallback importers, and serializes writes across the common intake page. Uncertain legacy Sales Tracker promotion writes still require manual verification; they are not blindly replayed. Receipt recovery must be rechecked after reloading, including stable ordering and identity.
- Before coordinated release, install and verify memo receipt SQL and the matching `ptg-memos` Edge Function alongside the prior catalog receipt and stock safety prerequisites. Both deployment and feature activation remain deferred.
- Added a disposable PostgreSQL scale regression using 8,321 synthetic catalog items per branch, four branches, 67 reference locations, 836 live stock rows, 3,449 units and 1,652 serials. Test enforces an eight-second per-statement limit. This models reported input size, not the actual customer's data, production compute or network performance.
- Latest previous Workspace candidate 68ba2a0fd144f9eb12711bffab889cd9ec714cba passed all eight listed checks. Final heads require revalidation. No production writes or backup changes.
