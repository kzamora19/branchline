# Branchline consolidated web release — HOLD (not deployed)

Prepared 2026-12-02. Scope: official Workspace, Sales Tracker, PTG, Data Desk, MegaFrame, MegaFlyer, MegaPost. Retired R6 installer excluded. P&L and profitability explicitly deferred.

## Pinned release candidate

| Repository | Official production branch and observed baseline | Candidate source pinned for validation |
|---|---|---|
| branchline | main — d922d0e8b8eac817c4b27e814ab21830ab0d90aa | 46579cb5fa776b93dfd3dbe417d1b06a647c7a4a |
| first-megasaver-ptg | migration/github-pages — c8374d1347be45ec077066a097e1895bc3c076bd | 93a1a77f9f8253ca52accf901555c9a157a20cf1 |
| megaframe-studio | main — 63e70efdf5a701473b610fe0c7b07cdcde2551bc | b8e50bb11e62e15e277589ac826ccc95d1eb5749 |
| flyer-studio | main — 0ecc8e9f435995503680ec40d55fa5c6407d33b1 | 32a46b955a20c8e4d23f9c69a7aa511544c2c849 |

Proposed Branchline sequence 2026120202 / Web release 2026.12.02.2 is candidate-only; production sequence remains 2026120201. Recheck all production manifests before release and advance monotonically if newer revisions exist. The official date-specific traffic and PS input code/test hunks were carried forward. Git ancestry still differs by one Branchline main commit; perform a reviewed candidate-only merge and rerun if it changes the tested tree. PTG deploy branch, MegaFrame main, MegaFlyer main were ancestors of their respective candidates.

## Phase outcomes and hard gates

| Phase | Candidate implementation | Remaining release/acceptance condition |
|---|---|---|
| 21 | Branch-admin local confirmed physical display history JSON comparison against 1–50 explicitly chosen, reverified central offers; matching exact branch/barcode/campaign/variant/current dates; missing or ambiguous evidence stays unavailable; no automatic queue mutation. | Confirm actual branch history and source-offer coverage. No durable centralized installation ledger; do not represent browser print events as installation proof. |
| 22 | Sales Tracker durable receipt recovery plus exact read-only PTG global and Sales Tracker authorized branch catalog comparisons for reviewed pilot-size catalogs. Uncertain writes stay locked. | PTG import itself lacks an atomic durable transaction receipt. Current record equality cannot establish which transaction wrote it. Full cross-destination atomic reconciliation is not accepted. |
| 23 | Draft weights and benchmark calibration sandbox using fictional observations; existing PS evidence unchanged. | Verified benchmarks, attendance and compliance source and formally adopted scoring policy are absent. No real composite ratings or rankings. |
| 24 | Calendar campaign reference packet with authorized branches and memo references; local packet validation/review in Data Desk and MegaPost; before/during/after invoice windows. | Packet is operator-supplied metadata, not verified cross-app asset-to-offer or invoice attribution. Persistent provenance across all Studio apps remains open. |
| 25 | Automatically derives last completed day/week/month and current YTD through yesterday; deterministic date ranges in Excel/PDF filenames. | Unattended recurring delivery is not implemented; recipient/channel, authorized server schedule and report data completeness must be defined. No emails sent. |
| 26 | Authorization and stale-session guards; bounded comparison; native source, browser, real local Auth and disposable database validation. | Fresh validation results for exact revisions below; live auth/performance acceptance only after controlled cutover. |
| 27 | Official functional changes preserved, PTG actual deployment baseline checked, candidate cache and version stamps reconciled. | Confirm clean merge tree and monotonic release versions across repositories before cutover. |
| 28 | Single pinned release package plan and isolated workflow checks. | All outstanding gates remain HOLD until resolved. No production merge, migrations, private package upload, release switch or publication authorized by this document. |

## Validation-only PRs and runs

- Branchline [PR #106](https://github.com/kzamora19/branchline/pull/106): [analytics/browser](https://github.com/kzamora19/branchline/actions/runs/46846130323), [shell](https://github.com/kzamora19/branchline/actions/runs/46846130409), [cross-app](https://github.com/kzamora19/branchline/actions/runs/46846130383), [disposable PostgreSQL](https://github.com/kzamora19/branchline/actions/runs/46846130432).
- PTG/Data Desk/MegaPost [PR #105](https://github.com/kzamora19/first-megasaver-ptg/pull/105): [candidate build/browser](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46846186592), [real local Auth/recovery](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46846186484).
- Unchanged MegaFrame [PR #58](https://github.com/kzamora19/megaframe-studio/pull/58): previous editor, private package and protected sign-in checks passed.
- Unchanged MegaFlyer [PR #40](https://github.com/kzamora19/flyer-studio/pull/40): previous editor and private package checks passed.
- Previous PTG real local Auth run 46841799852 succeeded; the new revision must be verified independently.
- These PRs target the candidate branches only and must not be merged into production. No production services are targeted by isolated test fixtures.

## Consolidated cutover sequence (plan only, not executed)

1. Resolve all above functional evidence/dependency gates; obtain exact installed-tag, benchmark, campaign-provenance and reporting source evidence without fabricating data. Finalize migration/receipt designs in a disposable database. Freeze candidate SHAs and verify all tests at those SHAs.
2. Record current production branch SHAs, web-release sequences, private editor package identities/digests and enabled promotion/Studio switches. Review database migration compatibility and approved backups. Never export credentials or sensitive data into the release record.
3. Review candidate-to-production diffs, reconcile baseline ancestry, confirm no testing routes, synthetic keys, fixtures, public private-editor bundles or accidental role grants. Produce audited isolated web builds and private editor package digests. Confirm final versions and rollback plan.
4. After explicit release authorization, apply only additive verified database changes through normal controlled procedures; verify compatibility before publishing. Stage compatible PTG/Studio builds and protected packages, then coordinate their switches with the official Workspace/Sales Tracker release. Do not expose private editors or enable unverified registry writes.
5. Verify authorized BM, admin and PS workflows, AE exclusions, cross-branch denial, six mounted frames, preserved drafts, header stability, print formats, pricing freshness, visitor date-cell inputs, dashboards and exports. Measure actual production load/switch latency versus baseline. Check mobile and desktop.
6. If any gate fails, stop cutover, preserve data/receipts, revert to the recorded compatible source/package/switch set. Any rollback web-release sequence must be higher, never lower. Do not reverse data-bearing migrations automatically. Publish a final evidence record only after actual acceptance.

**Release disposition: HOLD. No deployment has occurred.**
