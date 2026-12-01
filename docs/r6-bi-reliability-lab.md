# Branchline R6 Business Intelligence & Reliability Lab

Owner-approved scope: all recommendations in the December 1 workspace review. **NO DEPLOYMENT, NO PRODUCTION MERGES, NO PRODUCTION DATABASE CHANGES.** This is a source-development branch, not a published application. Do not use the production Pages origin for tests. Do not use real customer or account data in an unverified lab.

## Branch baselines and release gates
- Sales Tracker and persistent shell: `kzamora19/branchline:r6-bi-reliability-lab`.
- PTG, MegaPost and Data Desk: `kzamora19/first-megasaver-ptg:r6-bi-reliability-lab-ptg` (based on the actual `migration/github-pages` application branch; the same-name branch based on main is not the application baseline).
- MegaFrame: `kzamora19/megaframe-studio:r6-bi-reliability-lab`.
- MegaFlyer: `kzamora19/flyer-studio:r6-bi-reliability-lab`.
- Require a distinct Windows AppId, install directory, WebView2 profile, lab-only origin and allowlist; no production routes or production credentials in the test executable.
- Before integrating applications, verify every app endpoint, database project, RLS policy, asset bucket, OAuth redirect and cache origin against an isolated environment. Sales Tracker lab's current Supabase config disables live sign-in (synthetic demo only); other app branch configs are NOT yet isolated and must not be used against real data.
- Existing earlier staging preview installer is not the new R6 candidate.
- Preserve approved icons, stationary header, account name/role, original loading animation, responsive two-level navigation, independent app state, branch permissions, unsaved projects, secure token boundaries and production installer.
- Production deployment is a distinct approval after the whole feature checklist, automated tests, Windows/browser acceptance, rollback plan and owner verification.

## Approved enhancement checklist (not a declaration of completion)
### 1 — Reliability and data quality
- [ ] Crash recovery, versioned drafts, local/offline protection, idempotent retries, conflict-aware sync; no duplicated sales/stock movements.
- [ ] Admin health center: real connection status, errors, last success/freshness, pending sync; no fabricated health values.
- [ ] Data quality center: missing fields, duplicate invoices, unattributed transactions, invalid serials/classifications, missing costs, incomplete imports, promotion conflicts, reconciliation discrepancies, severity, assigned remediation, audit and closure.
- [ ] Tested backup/restore, retention and safe rollback; maintain last valid barcode and 60-day retention rules. Document storage/cost limits.
- [ ] RLS and role/branch authorization tests, structured logs, alerts, stable release checks.
- [ ] Database indexes and server aggregation measured with representative data; progressive shell-first loading, preserve original animation, cached read-only data with freshness labels.

### 2 — Sales Tracker executive dashboard and reporting
- [x] Initial source implementation: management-only Overview panel; reconciled signed net sales, target and achievement, forecast, store-count conversion, net sales per purchase invoice, prior-year comparison, cumulative actual/expected/projected chart, pace note, aggregate data quality flags, unavailable gross margin until verified costs.
- [ ] Verify source completeness for all selected branch/date combinations, distinguish zero from unavailable, report partial/summary-only coverage. Drill-down and explainable metric provenance for each card; daily/weekly/monthly/quarterly/annual/rolling 12-month comparisons and consistent filters.
- [ ] Company/district/branch/category/subcategory/brand/product/transaction hierarchy; category/subcategory trend choices have initial source changes.
- [ ] Payment/return reason/rate/delivery guarranty and fulfillment analysis; corporate AE reporting separated from PS targets.
- [ ] Verified acquisition costs and expenses; gross profit, gross margin, net income, operating expense ratio, break-even and GMROI. Never substitute SRP for acquisition cost.
- [ ] Configurable PS scorecard (proposed 40/20/15/10/10/5 weights), conversion, average ticket, attachment, consistency, reporting, working-day and category metrics; guard incomplete counts; PS-only targets rounded UP to P50,000; AE not part of branch PS pool and no assigned targets.
- [ ] Explainable traffic/conversion/ticket diagnostics, no claims of causation without evidence.
- [ ] Aggregated geographical city/barangay reports, repeat purchases, purchase frequency, recency, lifetime recorded sales, product preference and market coverage where valid denominators exist; privacy-safe aggregates, no individual address exposure.
- [ ] Inventory ABC/XYZ, aging, days of supply, reorder, stockout, interbranch transfer, liquidation, turnover, reconciliation and existing MOH/forecast improvements. Use appropriate valuation basis.
- [ ] Campaign before/during/after, sell-through, traffic and incremental sales analysis with valid comparison baseline, profitability only with costs.
- [ ] Daily/weekly/monthly/annual, PS coaching, stock and campaign reports with source coverage and authorized PDF/Excel exports.

### 3 — PTG and Data Desk
- [ ] Price timeline, upcoming/effective/expired promotions, conflict resolution, price change comparisons, barcode scanning, price replacement queue, print history/reprint, suspicious price checks, import reconciliation and reversible batch changes, branch-specific rules.
- [ ] Preserve approved memo authority, native PDF/Excel handling, active-date logic, SRP and master fallback rules; never overwrite older valid barcode when omitted.
- [ ] Data Desk admin hub for import review, system health/data quality/remediation, audit, retention/backup, role grants and safe staging configuration; no broad access expansion.

### 4 — Creative applications
- [ ] MegaFrame: batch framing/watermarks, subject positioning, locked official templates, alignment/layers, recoverable version history, shared branch templates, output presets/quality inspection, large collections; preserve genuine alpha photo openings and foreground layers.
- [ ] MegaFlyer: smart arrangements, memo-to-flyer drafts, validated live price check, photo reuse/fit, paid/freebie bundles, overflow detection, section presets, print preflight, revision comparison, branch variants; shared photo library, no duplicate storage; freebie placement must not shrink main photo.
- [ ] MegaPost: better mask/edge refinement and nondestructive sharpening/denoise, original-resolution export, website photo retrieval without redirect, validated promo price and period, readable adaptive logo, shape-aware layout, simple MegaFlyer-like controls, headline/description/stage/footer alignment, English/Filipino/Taglish captions, batch barcodes, multiple aspect ratios, content calendar, asset history, publication preflight.
- [ ] All studios: save/retrieve/restore unsaved work across switching, permissions, verified source-linked prices, exports, offline drafts and quota/large-file tests.

### 5 — Integration and assistant
- [ ] Authorized APIs/shared identifiers for product master, barcodes, active memo, price and photo provenance; maintain independent databases, no shared bearer tokens or cross-role leakage.
- [ ] Campaign workflow from stock opportunity to approved pricing to artwork to outcome measurement.
- [ ] Rule-based management assistant first; verified analytics and actionable links, no paid AI dependency for basic metrics. Optional authorized AI only after approved.
- [ ] Coordinated regression/acceptance covering all six applications and Windows installation; no production rollout until owner explicitly authorizes.

## Current status
Initial source changes and targeted regression cases committed for the executive dashboard, scoped data-quality checks and category/subcategory trends. Tests, UI and actual Windows runtime are not yet verified; all unchecked items remain open. No financial data availability assumption, no release build yet. Do not confuse the old installer with this branch.

## Workspace 3.0 ten-phase acceptance register — 2026-12-01
This register supplements the original checklist. Source presence is not verified runtime acceptance. Only local synthetic tests and specifically recorded CI results qualify as evidence. No production deployment is authorized. All items below remain open unless individually evidenced.

| Phase | Acceptance requirements / remaining gates | Source evidence |
|---|---|---|
| 1 Reliability | Crash recovery, versioned drafts, offline protection, sync status, retries/idempotency, conflict handling, duplicate sales/import/stock prevention, backups/restoration, rollback, structured logs/audit, app/database monitoring. Admin Health Center: six apps, auth, DB, shared asset library, actual service status, last success, errors, pending sync, freshness/storage. Data Quality Center: customer gaps, duplicate invoices, unassigned sales, invalid classifications/costs/serials/imports/promotion dates/targets/stock and reconciliation; severity, assignment, resolution history. | Initial quality signals and creative draft recovery exist; remediation, live checks and full testing open. |
| 2 Unified data/performance | Indexes, aggregation, paging, fewer requests, progressive interface-first load, freshness-aware read cache, barcode search, lazy load, image/memory optimization, controlled shared identifiers/APIs. Original animation, stationary header/no flicker, mounted frames/state, official icons, full name/role, collapsible two-level navigation, desktop/mobile, no duplicate controls, no fake auth. | Existing persistent shell and isolated sample mode; staging configuration and measured performance open. |
| 3 Advanced sales | Daily, yesterday, same weekday last week/year, weekly, MTD/MoM/YoY, rolling 12 months, quarterly, annual/YTD/projections, category/subcategory/brand/product, payments, return reasons, delivery/Guarranty, separate AE performance. Universal company→district→branch→category→subcategory→brand→product→original transaction drill-down with retained dates/filters and authorization. | Period comparisons and operational detail in source; full hierarchy and metric drill-down open. |
| 4 Executive dashboard/profitability | Clickable net sales, achievement, projection, projected achievement, conversion, average transaction, gross profit/margin, net income/margin, management attention; actual/expected/projected cumulative chart, prior periods, source/calculation/period/completeness. Verified costs/expenses, operating expense ratio, break-even, GMROI and validated imports/reconciliation; never use SRP as cost. | Added projected achievement and unavailable financial KPI cards; full clickable KPI detail and verified cost/expense sources open. |
| 5 PS/customer/inventory | Configurable 40/20/15/10/10/5 weighted scorecard, benchmarks, progress/rank/coaching and working days, sales per day, strongest categories, no-sale streaks, repeat customers, trends. PS-only branch target rounded UP to 50,000; AE excluded. Signed traffic×conversion×ticket diagnostic. City/barangay aggregates/density, retention/recency/frequency/lifetime, preferences, valid penetration, field marketing privacy. Inventory healthy/overstock/slow/dead candidate doughnut with drill-down, configurable rules, ABC/XYZ, aging, days supply, reorder, stockout, transfer, excess, liquidation, turnover, reconciliation, MOH/forecast; explicit valuation. | New signed diagnostic and inventory health chart source; advisory classification thresholds currently defaults, no management settings or verified liquidation policy; scorecard, maps, transfers and full drill-down remain open. |
| 6 PTG | Central approved historical/current/upcoming timeline, old/new comparison, overlaps/conflicts, expiry alerts, replacement queue, print history/reprint, barcode scanner, suspicious/missing price, reconciliation, rollback, branch pricing. Four clickable cards: new today, expiring tomorrow, conflicts, tags for replacement. 60-day admin-only retention, preserve last valid file and omitted barcodes, future offer never prematurely supersedes active. | Current-page four-card review preview on PTG lab branch; complete authorized price registry, verified last-printed history, replacement queue and retention regression open. |
| 7 Studios | MegaFrame: batch frame, subject position, lock templates, guides/layers, history, shared authorized templates, batch watermark, presets, quality/memory/recovery, true alpha openings and foreground overlays; full protected editor. MegaFlyer: existing shared library, arrangement, memo draft, live prices, fit, freebie bundles, overflow, presets, revision, branch variants, publication checklist (barcode, price, period, contact, photo, freebies, overlap, resolution, dimensions), full editor. MegaPost: mask/white halo/white surface, original-res export, nondestructive sharpening, website retrieval without redirect, validated prices/periods, simple controls, adaptive template/logo, EN/FIL/Taglish captions, slides, batch, shared templates, history/calendar/preflight, square 1080×1080/story 1080×1920/landscape from same editable project. | Draft-related source changes and local browser cases exist; full protected editor integration, visual quality and multi-format acceptance open. |
| 8 Campaign | Approved product master/SRP/memos→PTG→Sales Tracker/MegaFlyer/MegaPost→campaign assets/MegaFrame documentation/results→management; controlled APIs/provenance, independent DBs, no token reuse. Before/during/after, comparable baseline, sell-through, stock, traffic/conversion, verified GP, linked assets/activity and opportunity-to-evaluation workflow. | Initial comparisons in source; approved cross-app linking and authorization open. |
| 9 Assistant/reports | Existing robot with selectable evidence-based questions (target, promotion, coaching, stock, expiry, barangay, forecast, transfer, correction); scope, reasons, actions, missing data, supporting records. Rule-based first, paid AI only with separate authorization. Daily/weekly/monthly/annual, PS/inventory/campaign/quality/profit reports, PDF/Excel, charts/configurable sections, scope, dates, generation date, sources/completeness. | Initial management review actions and selected downloads in source; floating assistant integration and full report matrix open. |
| 10 Acceptance | All six apps and existing functionality; preserved state, recovery, search/import/export, valid charts/drill-down, role/branch controls, protected editors, price dates, no reload/flicker/duplicates/silent import failures/lost barcodes/false missing-data figures/production links/hardcoded figures/broken official icons. Measure startup, search, loading, switching, large exports/memory/recovery. One final verified installer with distinct identity/local storage, owner acceptance and rollback. | No consolidated release or production approval. |

### Required visual and functional references
- [ ] Integrated campaign architecture: verify controlled cross-app workflow and evidence.
- [ ] Intelligent Assistant: selectable questions and evidence-linked responses in existing floating robot.
- [ ] Daily Price Change Center: four clickable cards; current-page source preview committed, full authorized branch coverage and verified replacement queue open.
- [ ] Inventory Health Analysis: interactive doughnut and categorized record lists implemented in source; browser acceptance, configurable policy and full record access open.
- [ ] Sales Diagnostic Analysis: signed positive/negative contribution chart committed; browser verification with complete comparable period evidence open.
- [ ] PS Performance Scorecard: horizontal progress, configurable weights and validated scoring; incomplete evidence must prevent composite rating.
- [ ] Universal Analytical Drill-down: complete hierarchy and preserved filters, role scope.
- [ ] Executive cumulative actual/expected/projected chart and KPI drill-down; Health Center actual indicators; Flyer Publication Preflight; MegaPost multi-format previews.
All charts are functional components, not screenshots; original light/approved branding and responsive behavior required; never use sample figures as operational data.

### Current development checkpoint
- Branchline source changes: inventory classification and chart, signed driver chart, projected achievement and unavailable financial KPI cards; synthetic classification and syntax spot checks passed, new Node and browser regression cases committed. Native chart/interactive browser and full CI verification pending.
- PTG lab source changes: current-search-page price change review cards, deduplication, date validation and conflict review; replacement count intentionally unavailable until verified last-printed history exists. Synthetic date rollover and deduplication checks passed; build and protected browser acceptance pending.
- Current branch divergence observed before these commits: Branchline lab 43 ahead / 1 behind main; PTG lab 53 ahead / 28 behind migration/github-pages. MegaFrame and MegaFlyer labs each 2 ahead / 0 behind main. Do not merge production; reconcile baseline changes deliberately in staging later.
- The connector's commit workflow query returns PR-triggered runs only; no push CI pass is established from an empty result. Protected full editors, verified cost/expense data, staging endpoint parity and Windows installation testing remain gates.
- No installer rebuild, production merge, production database modification or production deployment performed.
