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
- Local Git clone in the current execution environment failed DNS resolution. Use GitHub branch/commit evidence and candidate CI; do not represent pending builds or unrun authenticated acceptance as passed.
