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

## Final scoped candidate acceptance — December 2, 2026 (supersedes earlier pending status)

The owner agreed to complete transaction recovery and security/merge preparation while keeping unfinished functionality disabled. This is acceptance of the **scoped, tested release candidate**, not full acceptance of every future feature or authority to deploy.

### Frozen application revisions

| Repository | Application source revision | Production baseline, unchanged | Behind production |
|---|---|---|---:|
| Branchline | `1c68eddad3217a3b9f6a8501417b9631020820a7` | `d922d0e8b8eac817c4b27e814ab21830ab0d90aa` | 0 |
| PTG / Data Desk / MegaPost | `d032c86deba32d57da0e33e272616ece46e3a4b3` | `c8374d1347be45ec077066a097e1895bc3c076bd` | 0 |
| MegaFrame | `558af6d1ad0050d860dc73f8c8b184f2206c7318` | `63e70efdf5a701473b610fe0c7b07cdcde2551bc` | 0 |
| MegaFlyer | `7a839249cb0676b79a89261bda46fc8e15f3497b` | `0ecc8e9f435995503680ec40d55fa5c6407d33b1` | 0 |

Branchline production ancestry was reconciled with candidate-only merge `1eb449d29d9d0c45d578e3656d4ea636a640a20f`: all added lines in the missing official commit's eight changed files were present or superseded by the candidate's higher release sequence. The merge retained the candidate tree and did not advance main. All four module manifests, protected entry stamps and the central release registry now identify sequence 2026120202 / Web release 2026.12.02.2; existing PTG and Workspace installation identities are retained.

PTG's cross-app and real Auth runs tested `0f68c76307a2556eae7ad87b60e5971b5837d3a9`. Its successor `d032c86deba32d57da0e33e272616ece46e3a4b3` changes only two dollar-quote delimiters in `supabase/tests/official-catalog-receipts.test.sql` (confirmed exact GitHub comparison); application, schema, Edge controller and auth test source are identical. Native source/build/browser and receipt CI reran successfully at the successor. Documentation commits after the frozen Branchline revision are not application changes.

### Final verification

All 12 major no-deploy workflows listed below passed. These are isolated synthetic/disposable results; they do not certify live production performance.

| Check | Verified result |
|---|---|
| [Branchline analytics/browser](https://github.com/kzamora19/branchline/actions/runs/46848480362) | Passed |
| [Workspace shell](https://github.com/kzamora19/branchline/actions/runs/46848480251) | Passed |
| [Six-app integration](https://github.com/kzamora19/branchline/actions/runs/46848480388) | Passed |
| [Sales Tracker database recovery 16/17](https://github.com/kzamora19/branchline/actions/runs/46848480242) | Passed |
| [PTG/Data Desk/MegaPost build, source, browser/mobile](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46848679638) | Passed |
| [PTG atomic catalog receipt 16/17](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46848679679) | Passed (supersedes earlier failed test-fixture quoting run 46848393878) |
| [Actual local Auth, protected Studio and MegaPost recovery](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46848393913) | Passed |
| [MegaFrame editor](https://github.com/kzamora19/megaframe-studio/actions/runs/46848268211) | Passed |
| [MegaFrame private package](https://github.com/kzamora19/megaframe-studio/actions/runs/46848268187) | Passed |
| [MegaFrame protected sign-in](https://github.com/kzamora19/megaframe-studio/actions/runs/46848268550) | Passed |
| [MegaFlyer editor](https://github.com/kzamora19/flyer-studio/actions/runs/46848257650) | Passed |
| [MegaFlyer private package](https://github.com/kzamora19/flyer-studio/actions/runs/46848257861) | Passed |

MegaFrame private candidate build: 8,081,159 bytes, logged SHA-256 prefix `6c4a18e64793df4e` (full digest must be captured from the actual immutable package when staging; not inferred). MegaFlyer private candidate build: 1,672,554 bytes, SHA-256 `8a033554876b876a235abc83854e87ed7a02a4ad16ef0e52b127cafda45aff2b`. No private object upload or delivery pointer change was performed.

### Recovery, compatibility and safe feature scope

- PTG's new `supabase/official-catalog-receipts-candidate.sql` uses an invoker, service-role-only RPC, current System Admin/session checks, private RLS-enabled receipt ledger and one transactional write/audit/receipt. Exact same actor, source name and canonical rows recover the original receipt rather than overwrite newer data. Duplicate input, branch-role access, revoked sessions and injected audit failure are tested; an audit failure rolls back product writes and the receipt. The Edge action `master-import-reviewed` requires an explicit server enable switch, which defaults to disabled. The UI has no legacy-write fallback, and a destination with an uncertain outcome prevents the next destination write. This is per-destination durability, not a distributed transaction across independent databases.
- Production compatibility was inspected using metadata-only SQL. Sales Tracker: PostgreSQL 17.11, all 17 writer/access prerequisites and all 18 required column types matched; source tables for quality review and campaign checks are present. PTG: PostgreSQL 17.11, existing product barcode uniqueness, audit outcome constraints and service-role read/write privileges match the fixture assumptions. No real business rows or credentials were retrieved. New Sales Tracker recovery RPCs/tables and PTG receipt RPC are **not installed in production**, intentionally.
- Release scope: enable completed read-only Daily Price Change Center; keep `NEXT_PUBLIC_PTG_ENABLE_CATALOG_PILOT_WRITES=false` and `PTG_ENABLE_REVIEWED_CATALOG_WRITES` disabled. Leave existing independently authorized legacy imports unchanged. Read-only current-record reconciliation, manually confirmed display comparison, fictional benchmark calibration, portable campaign reference review and completed-period report export are permitted as explicitly labeled limited functions. No automated physical-tag installation inference, official composite PS rating, cross-app attribution claim or unattended report delivery is enabled. P&L remains deferred.
- The earlier full-feature evidence requirements remain future enhancements, not claims of completed functionality. They are excluded from the stable release scope under the owner's instruction.

### Controlled deployment gate — not executed

Technical candidate acceptance: **PASS, 12/12 major workflows**. Deployment disposition: **HOLD — awaiting separately authorized coordinated cutover**. Before production publication, recheck the four live branch heads and manifest sequences, capture current private serving pointers and full digests for rollback, confirm recoverable backups and freeze the exact release source. The existing disposable-only install script must never be executed against production. Prepare a reviewed production-target transaction based on the exact tested additive Sales Tracker SQL in this order: prerequisites (read-only), `official-sale-write-receipts.sql`, `official-inventory-write-receipts.sql`, `official-import-recovery-plans.sql`, `official-quality-cases.sql`, recovery and quality grant/role verification. Verify installed RPCs before publishing a client that depends on them. PTG reviewed catalog writes stay disabled, so its candidate receipt SQL may remain unapplied until the separate controlled write-pilot activation; do not enable the pilot merely because its tests passed. Stage and hash-check private editor packages only as part of the authorized coordinated release. Preserve legacy production access rules and validated rollback set. Final live authenticated and performance checks can be performed after controlled cutover. Do not claim live acceptance beforehand.

No production merge, database mutation, function deployment, Pages publish, private package upload or delivery pointer change has occurred.
