# Branchline consolidated release 2026.12.05.1 — DEPLOYED 2026-12-06

Prepared 2026-12-05. It supersedes the 2026.12.02.2 candidate in [consolidated-release-20261202.md](./consolidated-release-20261202.md) and adds five improvements to the Backup Vault and rollback work.

## Production deployment record (2026-12-06)

The owner authorized immediate deployment. The sections below describe the candidate as prepared and are kept for history; the HOLD wording in them is superseded by this record.

| Project | Deployed commit | Edge Function | Live sequence |
|---|---|---|---|
| branchline (Sales Tracker) | 294f461 on main (candidate merged with hotfix #114) | `management-report-delivery` v1 (new) | 2026120501 |
| first-megasaver-ptg | e9f20ed on migration/github-pages | `ptg-products` v42 (was v41) | 2026120501 |
| megaframe-studio | 558af6d on main | `megaframe-editor-delivery` v11 (was v10) | 2026120202 |
| flyer-studio | 7a83924 on main | `flyer-editor-delivery` v14 (was v13) | 2026120202 |

- Sales SQL release bundle: a rollback dry-run passed, then the bundle was committed in one transaction. After the commit, the scheduled-report switch and the legacy write pause are off, all 11 release triggers are enabled, and business row counts are unchanged. No cron job or report secret was added.
- Hotfix #114 (received-and-sold before stock entry) was already live. The release bundle does not modify its functions. The combined chain (existing promotions → #114 → candidate SQL and tests → #114 test) passed on a disposable PostgreSQL 17 database before the push.
- New private MegaFrame/Flyer packages were uploaded without overwrite and read back with matching SHA-256 values before the controllers were redeployed. Earlier package objects remain for forward rollback.
- All four GitHub Pages deploys succeeded. `qa/verify-hosted-updates.mjs` passed for all four apps locally and in the hosted workflow (rerun after the first attempt raced the PTG Pages deploy). Unauthenticated calls to all four functions are rejected.
- PTG catalog pilot and display tags remain off. Staging was not touched.
- Backup exception approved by the owner: the pre-deploy export stalled on slow Supabase pooler throughput, so deployment relied on the verified full sets from 2026-12-06 09:07 PHT plus the restore-verified December 5 sets. Sales writes after 09:07 are captured by the next successful backup run.
- Still open: authenticated live checks of the MegaFrame/Flyer editor delivery and Sales workflows, and a post-deploy full backup.

## UI follow-up release (2026-12-06)

The follow-up web releases were deployed after the candidate regression workflows passed. The central registry and all four hosted module manifests were then verified successfully.

| App | Commit | Web sequence |
|---|---|---|
| Branchline / Sales Tracker | 09e98ef | 2026120601 |
| PTG | b11085b | 2026120607 |

- PTG adds a **Daily Price Changes** button beside **Refresh Logos** to show or hide the price center. The pinned three-column stock summary and positive-stock location filter were already live from the earlier PTG release.
- Sales inventory health is collapsible and includes sales-history coverage and an explanation of why positions are unclassified. Classification requires complete recorded sales history for every selling day in the 90-day window; the note identifies current branch coverage gaps without hardcoding them.
- The People page adds active staff headcount by branch and position. Managers serving multiple branches count in each branch, while profiles without a branch are grouped separately.
- Change password is available from the Workspace account dropdown and delegates to the app's own password action. Settings is labeled **Device notifications**.
- No production database migration was included in this follow-up. Scheduled management reports remain off; the PTG catalog pilot and display-tag tracking remain off; staging remains untouched.
- PTG build and targeted regression checks passed; the four Sales candidate workflows passed; hosted verification passed for all four apps. The live authenticated user flows were not independently checked in the browser because the available browser session was signed out.
- The post-deploy full backup and its 19:39 retry both failed for Sales after three attempts (`EXPORT_TOOL_FAILED`); PTG, MegaFrame and Flyer passed checksum verification. The retry finished at 20:13 PHT after the owner confirmed BitLocker is 100% encrypted with Protection On. A successful fresh Sales backup and independent restore verification remain pending.

### Product details and Overview refinement

- PTG web release **2026.12.06.8** (`500ffee`) is published: Visible price timeline and Central promotion registry are shown only to System Admins in Product Details. Branch users no longer request the registry preview; ordinary price warnings and printing are unchanged. The MACSBE source label is removed from the stock dialog, and the clickable quantity is larger and bolder.
- Sales web release **2026.12.06.2** moves each PS's recorded performance indicators into a read-only popup opened with **Performance scorecard** from their individual Sales dialog. **Back to PS sales** returns to that person's breakdown, and the recorded-sales evidence drill-down remains available. Scope, active-PS eligibility, selling-price calculations, privacy thresholds and unavailable-data safeguards are unchanged.
- Overview groups analyses under Sales and campaign performance, People and customers, Inventory, and Management and data quality. Sales totals, charts, key indicators, financial placeholders, scorecard tools and management review content are collapsible; only six sales indicators appear in the main KPI grid.
- Targeted Sales regression checks and synthetic browser checks passed for administrator, district manager and manager, including exact agreement with coaching-report figures and a narrow-screen popup. The broader analytics browser test reproduced its existing Comparison input visibility assertion failure locally on unchanged production code; all four candidate workflows, including the full analytics browser check, subsequently passed in GitHub Actions for `d773903`.
- Sales release `d773903` was fast-forward published to main. Pages deployment `47649466224` succeeded, and hosted verification passed for Sales `2026120602`, PTG `2026120608`, MegaFrame `2026120202` and Flyer `2026120202`, including the central registry. Authenticated live user flows remain unverified; the popup checks used isolated synthetic browser fixtures.
- No database or Edge Function deployment is required for these UI refinements. Staging and current business data are unchanged.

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

## Improvements and owner-approved settings

The candidate reflects the owner decisions below; production deployment remains on HOLD pending the release gates.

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
- Edge Function: `deno check` passed in the prior candidate run; targeted Node management-report data/delivery regression tests were rerun on Dec 5 and passed 17/17. The final deployed Supabase bundle check for `management-reports.mjs` remains a deploy-time gate.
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
2. Read-only hosted checks on 2026-12-05 confirmed the live module manifests, entry-page stamps and check assets pass at the recorded pre-release sequences; the central registry is stale. Current project configuration and deployed Edge Function source hashes match the protected full sets, and function identity/version/status maps match. The current MegaFrame/Flyer private package bytes match their controller-pinned SHA-256 values. The candidate hosted-update check correctly fails because the candidate is not deployed. Candidate campaign-attribution and scheduled-report switches/functions are absent from production. The initial names-only runtime secret inventory was denied for all four source tokens due to missing `edge_functions_secrets_read`. Follow-up inventories on 2026-12-06 using temporary 7-day, project-scoped tokens with only Edge function secrets read access succeeded for PTG (18 names), Sales (16), MegaFrame (11), and Flyer (11); no values were read. These inventories confirm secret-name metadata only, not runtime secret values. Do not deploy to resolve the registry mismatch while HOLD. See [rollback-readiness-20261202.md](./rollback-readiness-20261202.md).
3. Fresh pre-release full sets were captured for all four projects on 2026-12-05, passed checksum read-back verification, and are protected for 30 days. All four were then restored in separate isolated local Supabase stacks and passed `DATABASE_AUTH_STORAGE_MATCH`; the exact Vault registry records are marked `restore_verified`. Database/Auth rows, sequences, safeguards and actual Storage-file read-backs matched. Detailed counts are in [backup-vault-setup.md](./backup-vault-setup.md). This does not verify runtime secret values; old-client browser/workflow coverage is recorded under gate 4.
4. The focused PostgreSQL 17.12 rollback/cutback and legacy-write-pause rehearsal passed on 2026-12-05, including SQL tests on a clone of the protected Sales restore. A focused pinned baseline Sales-client browser test also passed against the additive candidate schema on an egress-blocked internal clone: the UI saved one synthetic CASH/pickup sale, the exact invoice appeared once, and QA stock decreased from 3 to 2. The offline client used cached Supabase JS 2.89.0 and SheetJS 0.18.5; the hosted static prefix was adapted only in the temporary copy. CSP blocked the external PSGC lookup in that Dec 5 run, so synthetic address values were typed; the December 6 follow-up below covers imports, autocomplete and the other Sales workflows. The disposable stack, relay, clone volumes and temporary client/dependency copies were removed; the protected restore volumes remain separate.

   December 6 follow-up on a fresh clone of the protected Sales restore, with all release SQL applied twice:
   - The catalog diff showed 0 removed and 0 changed objects. All 156 original functions and 56 old-client RPCs are unchanged.
   - The pinned old client, using the exact supabase-js and SheetJS 0.20.3 libraries, passed these workflows: product, inventory and sales-history imports; a live sale with PSGC autocomplete; the legacy write pause (pause blocks the save, then the save succeeds after unpausing); admin edit and delete; inventory adjustment; and inventory transfer.
   - The MegaFrame/MegaFlyer private package and controller rollback rehearsal passed 16/16.
   - PTG, Data Desk and MegaPost, on a fresh clone of the protected PTG restore with both candidate PTG SQL files applied twice and the candidate Edge Functions:
     - The catalog diff showed 0 removed, 0 changed and 79 added objects. All additions are in new schemas or are new service-role RPCs.
     - The production client `c8374d1` passed login, Product Master and Price Memo imports, product search, Maintenance Mode on/off and a Logo Manager Storage upload.
     - The baseline MegaPost editor retrieved and rendered a candidate-created project that uses the new `photoSharpness` setting. The stored record stayed unchanged, and a baseline re-save kept the setting.
     - Details are in [rollback-readiness-20261202.md](./rollback-readiness-20261202.md).

   At 21:44 PHT, the owner confirmed that the operator found no unresolved recent Sales Tracker imports or writes and reconciled any uncertain outcomes against source records. This is a time-bounded human attestation, not database evidence or coverage of other applications; repeat reconciliation during any future cutover window. The live schema has no durable candidate receipt/recovery tables, so absence of receipt rows cannot establish that no writes are uncertain. Do not treat this clone test as a live cutover or deployment approval; production remains HOLD. See [rollback-readiness-20261202.md](./rollback-readiness-20261202.md).
5. Local packaging passed: Supabase Edge Runtime v1.80.0 generated the ESZIP from the actual delivery entry point and its public dependencies. The archive contains the `management-reports.mjs` entry and `buildManagementReport` implementation. The hosted deployment has not run; confirm the deployed function at cutover without enabling scheduled delivery.
6. Apply migrations through the reviewed path only after the fresh verified Backup Vault set and private-artifact preservation checks.
7. Scheduled reports remain disabled by owner choice. If activated later:
   1. Set the Edge Function secrets and the Vault secrets.
   2. Run `official-scheduled-reports-cron-candidate.sql`.
   3. Rehearse with `test_send` to the owner's test inbox.
   4. Configure the approved recipient accounts, then enable `live_send` only after a successful test.
8. The free-plan schedule remains provisional: the current monthly source-egress projection is 7,230,596,601 bytes versus a 3,221,225,472-byte guard budget. The guard prevents exceeding the budget but may skip scheduled runs. Sunday's full capture finished at 09:16 PHT, so Monday's scheduled 01:00 set is less than the planner's required 20 hours after its base full set and is not representative. If the schedule remains unchanged, reassess after the first eligible daily set on Tuesday 2026-12-08 01:00 Philippine time. The daily cadence is not yet demonstrated within the free-plan budget.

## Deployment 2026-12-07 — Web release 2026.12.07.1

- Commit `88c9601` was pushed to `main` (fast-forward from `c02e634`). `qa/verify-hosted-updates.mjs` passed for Sales 2026120701, PTG 2026120608, MegaFrame 2026120202 and Flyer 2026120202. The hosted shell serves `styles.css`, `auth-app.js` and `backup-center.js` at the 2026120701 stamps, and the service-worker cache is `branchline-shell-v203-web-2026120701`.
- Pre-deploy validation:
  - Full `node --test` regression: 469 tests, 449 passed, 0 failed, 20 skipped. It ran against the isolated lab origin with temporary Playwright, pdfmake and Poppler test dependencies, which were removed afterward.
  - `tests/official-analytics-browser.cjs` passed in both default and `--overview-scorecards` modes, including the Comparison-input checks.
  - Release checks (`web-release`, `executive-dashboard-r6`, `ps-ranking-table`, `table-ui`) passed 48/48. `node --check auth-app.js` and `git diff --check` passed.
  - Backup suites passed 36/36, and the runner self-test passed.
- Backup Vault:
  - `scripts/backup-vault-retention.sql` was applied to the Backup Vault in one transaction. The 51 registry rows (40 active) have an identical before/after fingerprint, and every project remains `VERIFIED_WITHIN_POLICY`.
  - The private runner scripts were updated from the reviewed release. The previous scripts are kept in `scripts-backup-20261207-142035` under the runner folder. The scheduled task is unchanged.
  - Fixes from review: a set removed by Drive retention is never uploaded to Drive again. When Drive is full, the runner applies Drive retention once and retries the upload; otherwise Vault pruning stays disabled.
- Not changed: production application data, staging, P&L, Center reporting (still disabled), and existing backups. No set was pruned.
- Schedule: the Dec 7 pre-release full sets finished about 10:31 PHT, so the Dec 8 01:00 set is less than 20 hours after its base and is not representative. The first representative daily set is **Dec 9 01:00 PHT**. Recompute the plan then. If the representative four-source database run is above 36,097,244 bytes, reduce the cadence; do not raise the guard.
