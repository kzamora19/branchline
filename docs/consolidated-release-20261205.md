# Branchline consolidated release candidate 2026.12.05.1 — HOLD (not deployed)

Prepared 2026-12-05. It supersedes the 2026.12.02.2 candidate in [consolidated-release-20261202.md](./consolidated-release-20261202.md) and adds five improvements to the Backup Vault and rollback work.

Scope exclusions:
- P&L and profitability.
- The separate R6 workspace and the Windows installer.
- Branchline Unified Integration Staging, which is untouched.

No production merge, migration, Edge Function deploy, cron registration, release switch or publication has been performed.

## Pinned candidate

| Repository | Branch | Candidate | Sequence |
|---|---|---|---|
| branchline (Workspace, Sales Tracker) | official-improvements-candidate-20261202 | this commit | 2026120501 |
| first-megasaver-ptg (PTG, Data Desk, MegaPost) | official-improvements-candidate-20261202 | e9f20ed | 2026120501 |
| megaframe-studio | official-improvements-candidate-20261202 | 558af6d (unchanged) | 2026120202 |
| flyer-studio | official-improvements-candidate-20261202 | 7a83924 (unchanged) | 2026120202 |

Before any cutover, recheck the production manifests and advance the sequences monotonically if newer production revisions exist. A forward rollback publishes prior compatible behavior at a sequence higher than the deployed one. It never restores an old database snapshot.

## Improvements (all disabled or gated until the owner approves them)

### 1. PTG and Data Desk catalog writes (PTG 04e5c33)

What it does:
- Reviewed two-destination publication in receipt-sized parts.

How it was tested:
- Permissions.
- Duplicate prevention.
- Interrupted-import recovery.
- Single-destination reconciliation.

### 2. Display price-tag replacement tracking (PTG 685c3b8)

What it does:
- Branch-level replacement history and a list of tags that need updating.
- Staff confirm each physical replacement.
- Unconfirmed tags stay visible.

Gating:
- Flags `NEXT_PUBLIC_PTG_ENABLE_DISPLAY_TAG_TRACKING` and `PTG_ENABLE_DISPLAY_TAG_TRACKING`.

Owner rule needed:
- The overdue threshold. The placeholder is more than 3 days.

### 3. Official composite PS score (`ps-composite-score.js`)

What it does:
- A scorecard with data verification.

Gating:
- Official rankings stay disabled while `window.BranchlinePsCompositePolicy` is unset or draft.

Owner rules needed:
- Approved metrics.
- Weights.
- Eligibility.

### 4. Cross-app campaign attribution

Files:
- `supabase/official-campaign-attribution-candidate.sql`
- `campaign-attribution.js`

What it does:
- Links campaigns to assets (MegaFrame, Flyer, MegaPost), products, branches and promo periods.
- Shows sales only where source records support the link.
- Flags 10 gap types for review.

Gating:
- `window.BranchlineCampaignAttributionEnabled`.

### 5. Scheduled management reports

Files:
- `supabase/official-scheduled-reports-candidate.sql`
- `supabase/functions/management-report-delivery/`

What it does:
- Approved schedules for completed Manila-calendar periods.
- Recipient access is re-checked when the report is sent.
- Idempotent queueing, leased claims, and retry with backoff (5 min doubling, capped at 6 h, failure after 5 attempts).
- Delivery logs contain checksums and no payloads.

Gating:
- The `management_report_switch` (`enabled` and `live_send`) is off, and no channel adapters are registered, so runs record `dry_run`.
- `window.BranchlineScheduledReportsEnabled`.

Owner inputs needed:
- Recipients.
- Channel.
- Cadence.
- Policy version.
- Approval of live channels.
- The pg_cron job, registered at activation.

## Regression evidence (synthetic and local; no production data was written)

Sales Tracker and Workspace:
- Full Node suite: 458 tests. Every failure reproduces at the HEAD baseline: 20 failed and 4 cancelled, in browser, pdfmake and export tests that depend on the environment. There are 0 new failures.
- Web-release tests: 12/12.
- Disposable PostgreSQL 17 chain: `LOCAL_CHAIN_PASS`.
- Campaign SQL: `CAMPAIGN_ATTRIBUTION_TEST_PASS`, with 2 mutations caught.
- Scheduled reports SQL: `SCHEDULED_REPORTS_TEST_PASS`, with 3 mutations caught.
- Delivery runner: 7/7 tests.
- Edge Function: `deno check` passes.
- End-to-end dry run of the runner against the real SQL: 0 channel sends, idempotent re-run, and a single claim under concurrency.

PTG, Data Desk and MegaPost:
- `tsc`: clean.
- `next build`: passes.
- lib tests: 142/143. The 1 failure is the pre-existing `sales-insights-contract` line-ending failure.
- Release tests: 6/6.

MegaFrame:
- CI unit tests: 4/4.
- Syntax checks: pass.
- Private package build: passes.

Flyer:
- 33/33 tests in 18 files.

Rollback:
- The forward-rollback and preflight suites are included in the Sales run.
- The actual-tree rehearsal is in [rollback-readiness-20261202.md](./rollback-readiness-20261202.md).

## Release gates still on HOLD

1. Explicit owner authorization for production deployment.
2. Owner business rules for items 2, 3, 4 and 5.
3. Verify at deploy time that the Supabase bundle includes `management-reports.mjs`, which `index.ts` imports via `../../../`.
4. Apply the migrations through the reviewed migration path only after a fresh verified Backup Vault set.
