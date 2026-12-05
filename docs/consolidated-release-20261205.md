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

Owner decision (2026-12-05):
- Keep the candidate's existing overdue rule: more than 3 days.

### 3. Official composite PS score (`ps-composite-score.js`)

What it does:
- A scorecard with data verification.

Gating:
- Owner-approved candidate policy `PS-2026-1` (2026-12-05): target achievement 40% capped at 150%, sales 30%, transactions 15%, assisted-client conversion 15%; completed monthly periods; at least one transaction; missing/invalid data makes the specialist ineligible. Scores normalize each metric against the best eligible specialist.
- Official rankings still require a completed period and verified source data.

### 4. Cross-app campaign attribution

Files:
- `supabase/official-campaign-attribution-candidate.sql`
- `campaign-attribution.js`

What it does:
- Links campaigns to assets (MegaFrame, Flyer, MegaPost), products, branches and promo periods.
- Shows sales only where source records support the link.
- Flags 10 gap types for review.

Gating:
- Enabled in this candidate after explicit owner approval. It remains source-backed: attribution is displayed only when the supporting records exist, and gaps are flagged.

### 5. Scheduled management reports

Files:
- `supabase/official-scheduled-reports-candidate.sql`
- `supabase/functions/management-report-delivery/` (`index.ts`, `delivery.mjs`, `channels.mjs`)
- `supabase/official-scheduled-reports-cron-candidate.sql` (unattended pg_cron trigger)

What it does:
- Approved schedules for completed Manila-calendar periods.
- Recipient access is re-checked when the report is sent.
- Idempotent queueing, leased claims, and retry with backoff (5 min doubling, capped at 6 h, failure after 5 attempts).
- Delivery logs contain checksums and no payloads. Error messages redact email addresses.
- Unattended trigger: pg_cron calls the Edge Function every 5 minutes through `pg_net`, using the `x-cron-secret` header. The URL and the secret are read from Supabase Vault.
- Email is the only channel in this release. Push is refused at the table, at schedule save, and in `approved_channels`, because push payloads cannot carry a report.

Delivery modes (`management_report_switch`; all off by default):
- `enabled=false`: nothing is queued.
- `enabled=true` only: `dry_run`. The report is built and checksummed, and nothing is sent.
- `test_send=true`: every delivery goes only to the single `REPORT_TEST_INBOX` address, with a `[TEST]` subject, and is logged as `test_sent`. It never falls back to a real recipient. A test delivery uses up that period's delivery for each recipient, so live sending starts from the next completed period.
- `live_send=true` with `email` in `approved_channels`: sends to the recipient's Auth email and logs `sent`. `live_send` and `test_send` cannot both be on.

Edge Function secrets (set at activation; never commit them):
- `CRON_SECRET`.
- `REPORT_EMAIL_FROM`.
- `REPORT_TEST_INBOX` (optional; turns on the test channel).
- `REPORT_EMAIL_PROVIDER` is one of:
  - `resend`, with `RESEND_API_KEY`. Calls carry an `Idempotency-Key` per delivery and checksum.
  - `gmail`, with `GMAIL_USER` and `GMAIL_APP_PASSWORD`.
  - `smtp`, with `REPORT_SMTP_HOST`, `REPORT_SMTP_PORT` and `REPORT_SMTP_TLS`, plus optional `REPORT_SMTP_USER` and `REPORT_SMTP_PASSWORD`. `REPORT_SMTP_TLS=false` still upgrades through STARTTLS when the server offers it. A plaintext connection is allowed only for an unauthenticated relay such as a local capture inbox; credentials are never sent without encryption.
- If no provider is set, runs stay `dry_run`.
- Vault secrets `management_report_function_url` and `management_report_cron_secret` are needed before the cron script runs.
- SMTP has no provider-side deduplication. If the function crashes after the server accepts a message but before the result is recorded, the retry can send it again (at-least-once delivery). Resend deduplicates these retries through the idempotency key.

Gating:
- `management_report_switch` is off. `test_send`, `live_send` and `approved_channels` are empty or false.
- `window.BranchlineScheduledReportsEnabled`.

Owner choices (2026-12-05):
- Daily cadence; `RPT-2026-1`; Gmail provider selected.
- Email delivery is explicitly to remain off until later. No recipient schedule, Gmail secrets, test inbox, or cron job has been configured.
- The candidate send time of 07:00 Manila is only a proposed default, not an active schedule.

## Regression evidence (synthetic and local; no production source application data was modified)

Sales Tracker and Workspace:
- Full Node suite: 458 tests. Every failure reproduces at the HEAD baseline: 20 failed and 4 cancelled, in browser, pdfmake and export tests that depend on the environment. There are 0 new failures.
- Web-release tests: 12/12.
- Disposable PostgreSQL 17 chain: `LOCAL_CHAIN_PASS`.
- Campaign SQL: `CAMPAIGN_ATTRIBUTION_TEST_PASS`, with 2 mutations caught.
- Scheduled reports SQL: `SCHEDULED_REPORTS_TEST_PASS`, with 3 mutations caught. It now also covers the test-send and live-send modes, the switch constraints, and refusal of push.
- Delivery runner and email channels: 10/10 tests, including Resend retry with an idempotency key against a local HTTP sink. A mutation that let test mode fall back to a live channel was caught.
- Edge Function: `deno check` passes.
- Unattended delivery end-to-end (synthetic, on a disposable local Supabase stack with a Mailpit capture inbox; deleted afterwards): `REPORT_DELIVERY_E2E_PASS`, 32 checks. The real candidate SQL, the cron script, Vault secrets, pg_cron with pg_net, the Edge Function, GoTrue users and SMTP were all used. It proved:
  - The cron script is idempotent, and calls without the scheduler secret are rejected (401).
  - REST and JWT access controls work. Push is refused.
  - Switch off: nothing is queued. Dry run: zero emails, with a stable checksum.
  - Test mode: both reports went only to the test inbox, marked `[TEST]`.
  - Live mode: each recipient received only their own branch-scoped report, with no customer names.
  - SMTP outage: a retry was scheduled after 4.9 minutes, and the report was delivered on attempt 2 as exactly one email.
  - Access is re-checked at send time (`skipped_access`).
  - Three concurrent triggers plus cron produced one email per delivery.
  - Repeat cycles add nothing.
  - History is scoped per role.
  - Edge logs contain no addresses or secrets.
  - Totals: 15/15 cron runs succeeded, with HTTP 200 each time.
- No live report was sent to any real person or address.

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

1. Owner authorization for production deployment was received on 2026-12-05, but deployment remains on HOLD until the mandatory gates in [rollback-readiness-20261202.md](./rollback-readiness-20261202.md) pass.
2. Verify current hosted manifests and actual deployed artifacts, including private package bytes/digests and feature switches; resolve stale registry values.
3. Fresh pre-release full sets were captured for all four projects on 2026-12-05 and passed checksum read-back verification; they are protected for 30 days. This new set has not itself been restore-verified. The earlier current-key sets passed all four isolated restores on 2026-12-04.
4. Verify exact old-client compatibility, pending receipt reconciliation, and write safeguards against the current production schema. Keep affected writes paused if compatibility is not proven.
5. Verify at deploy time that the Supabase bundle includes `management-reports.mjs`, which `index.ts` imports via `../../../`.
6. Apply migrations through the reviewed path only after the fresh verified Backup Vault set and private-artifact preservation checks.
7. Scheduled reports remain disabled by owner choice. If activated later:
   1. Set the Edge Function secrets and the Vault secrets.
   2. Run `official-scheduled-reports-cron-candidate.sql`.
   3. Rehearse with `test_send` to the owner's test inbox.
   4. Configure the approved recipient accounts, then enable `live_send` only after a successful test.
8. The free-plan schedule remains provisional: the current monthly source-egress projection is 7,230,460,386 bytes versus a 3,221,225,472-byte guard budget. The guard prevents exceeding the budget but may skip scheduled runs; reassess after the representative daily set on 2026-12-07 01:00 Philippine time.
