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
