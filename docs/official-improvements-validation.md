# Official application improvement candidate — December 2, 2026
Owner changed the testing/release target from the separate R6 Windows workspace to the existing official web applications. Do not deploy, merge to production, publish private packages, write live data, or rebuild the R6 installer. The twenty-item improvement register remains the source of acceptance requirements except for the R6 Windows installer requirement, which is retired; final web application regression and controlled release preparation replace it. Preserve all prior development branches as reference, not as the release target.

This candidate is based on the official main commit 897b04bc05a0ce3e98307922e22baa0f1df4e405. Carry forward Sales Tracker analytics and guarded mutation handling, scoped health observations with the official app routes, and portable tests. Official Supabase config, account handling, header assets and deployment branches are retained. For fixture-only tests, the ephemeral runner substitutes the synthetic configuration and restores the original afterward. The cross-app test uses official app URLs with mocked authentication, requests and sandbox content. No real account sign-in is simulated as verified production access.

Pinned related official candidates:
- PTG/MegaPost/Data Desk: 519df4a1beb3af8d8102135194fb7f78ab9e3a43 (official protected editor, recovery, photo sharpening, price review flag, preview tools; no local workshops).
- MegaFrame: 574f97be5f411eca2bb29553e534abe79d5cad2d (quality preflight and official private bundle tests).
- MegaFlyer: 0833db614ff0adb05a33740f3962de61c6626453 (ordered encrypted draft-vault operations and official private packaging / recovery tests).

All candidates have separate no-deploy checks; Vercel automatic deployment disabled in candidate configuration. No push to live branches. The production deployment workflows are unchanged. The R6-only helper bridge, sample login routes, local studio workshops and sample template namespaces are intentionally not ported. The production management assistant navigation, full Data Desk reconciliation and other unfinished improvements require explicit integration and verification, not a claim of parity. Actual authorized backend recovery, generalized transaction idempotency and all twenty final acceptance gates remain incomplete. Prior disposable PostgreSQL promotion transaction rollback and backup/restore test passed; re-run using official candidate. No production or staging database modification in this transfer.

## December 2 continuation — verified candidate checkpoint

**Not final acceptance. No deployment authorized.** The previously reported local-only commits a3f9d2a and 9f285cc could not be retrieved from GitHub; these verified changes are independently implemented on the official candidate branches, not represented as recovery of those exact commits.

| Repository | Tested source revision | Evidence |
|---|---|---|
| Branchline / Sales Tracker | 7c650f938e53bad58ce7c70e5b6e8525a73de3f7 | [Shell](https://github.com/kzamora19/branchline/actions/runs/46795321679), [disposable transaction recovery](https://github.com/kzamora19/branchline/actions/runs/46795321779), [analytics and recovery](https://github.com/kzamora19/branchline/actions/runs/46795321598), [cross-app fixture regression](https://github.com/kzamora19/branchline/actions/runs/46795321574): all successful |
| PTG / MegaPost / Data Desk | c0f6eb98829409662e4efe2c99f335fda4e66bdd | [Official candidate workflow](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46794438235): successful, including protected recovery with mock authentication and full MegaPost browser checks |
| MegaFrame | 466c86da45c9f268dfde3ac937b633e47385b8d4 | [Protected sign-in](https://github.com/kzamora19/megaframe-studio/actions/runs/46773830038), [editor](https://github.com/kzamora19/megaframe-studio/actions/runs/46773829990), [private package](https://github.com/kzamora19/megaframe-studio/actions/runs/46773830128): successful |
| MegaFlyer | 0833db614ff0adb05a33740f3962de61c6626453 | [Editor](https://github.com/kzamora19/flyer-studio/actions/runs/46773221150), [private package](https://github.com/kzamora19/flyer-studio/actions/runs/46773221169): successful |

### Improvement 1 implementation and verification
- Candidate-only regular-sale receipt SQL and client integration: transactionally associate a scoped request identifier with an exact payload and result. Same request replays the receipt; changed payload, duplicate new invoice, and stale edit are rejected. Extend to four existing noncentral promotion sale and correction writers. Central promotion ticket-based receipt logic is retained. Invalid or missing mutation responses are treated as uncertain, not success.
- Candidate-only legacy and unified inventory receipt SQL and client integration: lock the branch, bind receipt to snapshot timestamp and payload, reject changed retry and stale snapshot, preserve stock/serial consistency. Test both actual writer definitions in disposable PostgreSQL with synthetic fixtures, including authorization and rollback checks.
- All uncertain unified import jobs now stop instead of automatically replaying. Durable reconciliation of all catalog and historical batch import paths across reloads remains open.
- PTG isolated build now substitutes known production project references in runner-only sources, while keeping the production-reference guard fail-closed. The test photo host and product lookup interaction were corrected. Full no-deploy workflow passed; no production application configuration was altered.
- Earlier staging SQL probes verified synthetic studio backup version conflicts and duplicate prevention, and promotion memo duplicate/conflict handling; synthetic writes rolled back. Read-only production function/schema inspection supplied compatible writer definitions for synthetic fixtures, not production data. No production writes or SQL release application performed.

### Remaining acceptance gates
1. Real authenticated protected-editor recovery/sync through isolated backend, including end-to-end authorization and cross-device scenarios. Passing mock browser tests or staging SQL separately does not establish this.
2. Full durable catalog and historical batch import reconciliation, release integration for the two new receipt SQL scripts, and isolated backend verification of the exact release schema. The staging project currently does not represent the complete Sales Tracker database. Existing direct RPC clients are not claimed to be globally protected by the new candidate wrappers.
3. Improvement 1 remains open; follow the existing sequential development requirement. Items 2–19 have not been accepted; item 20 has partial regression evidence only. Do not describe green CI as final acceptance.

All source changes are confined to the official candidate branches. No merge, production deployment, private package publication, or Windows installer rebuild. This documentation checkpoint records the tested source revisions above; any subsequent docs-only commit is not a new application implementation.

## Follow-on import and studio recovery validation

- Server-backed reviewed import recovery plans and atomic per-step receipts: `acdee96b59154b4547c48f13067c055508719a70`. Actual existing writer definitions tested in disposable PostgreSQL: catalog replay, historical sales and stable batch attribution, daily payment breakdown receipt, ordering, payload conflict, incomplete-plan continuation, explicit fresh generation, actor isolation, and rollback. [Passing database run](https://github.com/kzamora19/branchline/actions/runs/46796718620).
- Stable reviewed-input digests and deterministic batch identifiers across reopened import reviews: `c946d423ec148728293c1c595ac463d773d87043`. [Passing source/browser workflow](https://github.com/kzamora19/branchline/actions/runs/46796811723).
- Unified and legacy catalog/sales/daily import screens wired to durable plans: `d74bf7776b72cbd80f6e7a37304c2fa08740d493`. [Transaction recovery](https://github.com/kzamora19/branchline/actions/runs/46796936044), [shell](https://github.com/kzamora19/branchline/actions/runs/46796936053) and [cross-app regression](https://github.com/kzamora19/branchline/actions/runs/46796936065) passed; [analytics/UI regression](https://github.com/kzamora19/branchline/actions/runs/46796936041) status at checkpoint: in_progress. These tests are synthetic/disposable; the source integration does not constitute authenticated production acceptance.
- Staging MegaPost project RPC tested with synthetic users/branches and service-role execution: initial save, revision save, exact readback, stale edit rejection, cross-branch access rejection, account deactivation, direct grant restrictions and rollback all passed. No synthetic records retained. This is a database authorization/consistency test, not an actual browser login test.
- Same reviewed input under the same authorized account retrieves the server plan and original receipts; a deliberate fresh generation is available for a completed plan after explicit confirmation. Different review inputs form a different plan. No raw import payload is retained in the new receipt ledger.
- Remaining gates: integration of all candidate SQL release scripts into an exact isolated release schema, true authenticated protected editor recovery/sync, and full acceptance of the twenty-item register. The execution environment could not resolve the staging HTTP endpoint; existing connectors supplied SQL and source inspection but not a real browser sign-in. No production write, deployment, merge or R6 installer build. Improvement 1 remains open.

## Integrated install and real authentication recovery

- Branchline candidate `2b5303f8f64086bd2329351d0a4ffafaf204b253`: a transactional SQL installation unit applies all three recovery scripts in dependency order, validates existing RPC prerequisites, verifies RLS and direct-access restrictions, and rejects non-disposable database names. Repeat installation passed in the disposable fixture. [Transaction recovery](https://github.com/kzamora19/branchline/actions/runs/46801155516), [workspace shell](https://github.com/kzamora19/branchline/actions/runs/46801155780), [cross-application regression](https://github.com/kzamora19/branchline/actions/runs/46801155620), [analytics/UI](https://github.com/kzamora19/branchline/actions/runs/46801155534): all passed. This is not a complete production-schema clone or a production-ready deployment authorization.
- PTG candidate `9f085cd971fc7d8928ad166a7e60c05b832e7ebd`: [real local Supabase Auth and Studio recovery](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46801765743) passed, including actual candidate MegaFrame/Flyer browser vaults in independent Chromium contexts, real JWTs and one-use proof gateway, duplicate/version conflict handling, encrypted cross-session restoration, cross-account isolation, tamper rejection, preserved local draft, session revocation, and destruction of disposable test services. The run used application sessions seeded after real Supabase sign-in; it did not exercise the full hosted PTG login controller. [Official PTG/MegaPost regression](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46801765812) also passed.
- Further PTG candidate `f1b4ff603e2e665c1b49ef2500cc2c3e5407f7cb` uses the actual candidate PTG login and products controllers, read-only extracted login/project SQL definitions, and loopback-only services for MegaPost project HTTP saves/revisions and authorization. The initial test-only Deno/Next dependency problems were corrected. Latest workflow statuses at checkpoint:
- [Official protected Studio real Auth recovery (LOCAL ONLY)](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46802138863): in_progress.
- [Official PTG and MegaPost Candidate (NO DEPLOY)](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46802138795): in_progress.

### Master plan provenance

The user's December 1 original continuation document, `Pasted text(20261201-143618).txt`, establishes the controlling ten-phase scope: reliability/data quality/security; unified data and optimization; advanced sales analytics; Executive Dashboard and profitability; PS/customer/inventory intelligence; PTG pricing control; creative studio enhancements; campaign integration; assistant/reporting; final web regression and release preparation. All mandatory visual references (drill-down, PS scorecard, diagnostic chart, inventory doughnut, price-change cards, assistant and cross-app architecture) plus Executive Dashboard, health center, preflight and multi-format previews remain applicable. The December 2 user direction supersedes the R6 installer and separate test workspace requirements, not functional requirements. The exact original numbered twenty-item register was not located in the retrieved original documents or candidate checklist; do not invent titles or claim acceptance for unverified items.

Remaining acceptance: full protected editor UI/delivery integration, exact release-schema compatibility, latest real controller regression completion, and every other outstanding requirement in the user's master plan. No production deployment, merge, database write, credential changes or installer build.

## December 2 — full editor and database recovery follow-up

- Both previously pending tests at PTG candidate `f1b4ff603e2e665c1b49ef2500cc2c3e5407f7cb` passed: [actual PTG login, MegaPost project API, authenticated Studio vault recovery](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46802138863) and [official PTG/MegaPost candidate regression](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46802138795).
- Read-only production metadata inspection confirmed PostgreSQL 17.11, sixteen required existing authenticated writer/access RPCs, the restricted inventory lock, and all eighteen required column names and types. No production records or schemas were modified. This checks the specific recovery prerequisites, not complete hosted schema equivalence.
- Branchline candidate `5a913b116e4a5969cf1639ffdf1def8b928bd79a`: column/type preflight, PostgreSQL 16/17 matrix, and actual dump/restore of persisted synthetic sale, inventory and catalog-import receipts. Both database jobs passed, including replay without duplicate sale or stock deduction, restored data equality and private-ledger grant checks: [CI evidence](https://github.com/kzamora19/branchline/actions/runs/46805377750).
- PTG candidate `f50ebde9945eeb48cc35e39d1e63fcdc29c3cf9e`: added full private MegaFrame and MegaFlyer candidate editor builds to the isolated authenticated browser test. Source package integrity and exact vault source comparisons passed. Test uses the actual editor serializer/save/restore and injected MessagePort bridge, actual local PTG Auth and cloud RPCs, separate Chromium contexts, and a test parent. It does not exercise the live hosted delivery endpoint or public launcher. Private HTML is never published.
- Current run status at checkpoint:
  - [branchline run 46805377750](https://github.com/kzamora19/branchline/actions/runs/46805377750): success.
  - [first-megasaver-ptg run 46805197104](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46805197104): in_progress.
  - [first-megasaver-ptg run 46805197107](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46805197107): in_progress.
- Improvement #1 remains open until the full-editor test result is verified and any outstanding hosted delivery and release schema acceptance gaps are resolved. No subsequent numbered improvement is represented as accepted. No production deployment, merge, database write, credential change, paid service or R6 installer build.

## Original numbered acceptance register — recovered from December 1 conversation

The original ordered titles were recovered from the December 1 sequential-improvement discussion at 15:32 UTC. The owner subsequently retired the separate R6 testing workspace and Windows installer; item 20 now requires final official web application regression and controlled release preparation. The numbering is unchanged. Earlier ten-phase summaries are broader groupings, not substitutes for this register.

| # | Original improvement | Acceptance status |
|---|---|---|
| 1 | System Reliability and Recovery | Candidate accepted; hosted release verification deferred to item 20 |
| 2 | Data Quality Center | Candidate core verified; cost and dealer-wide import workflow dependencies remain tracked for items 7 and 13 |
| 3 | System Health Center | Candidate core verified; server-wide metrics/hosted verification tracked at final release |
| 4 | Unified Data and Performance Optimization | Not yet accepted |
| 5 | Advanced Sales Analytics | Not yet accepted |
| 6 | Universal Analytical Drill-down | Not yet accepted |
| 7 | Executive Dashboard and Profitability | Not yet accepted |
| 8 | PS Performance Scorecard | Not yet accepted |
| 9 | Sales Diagnostic Analysis | Not yet accepted |
| 10 | Customer Intelligence | Not yet accepted |
| 11 | Inventory Health Analysis | Not yet accepted |
| 12 | PTG Daily Price Change Center | Not yet accepted |
| 13 | Data Desk Improvements | Not yet accepted |
| 14 | MegaFrame Studio Improvements | Not yet accepted |
| 15 | MegaFlyer Studio Improvements | Not yet accepted |
| 16 | MegaPost Studio Improvements | Not yet accepted |
| 17 | Integrated Campaign Architecture | Not yet accepted |
| 18 | Intelligent Assistant | Not yet accepted |
| 19 | Automated Management Reports | Not yet accepted |
| 20 | Final Regression Testing and Windows Installer (installer requirement superseded; official web release preparation) | Partial regression evidence; not accepted |

Original item 1 acceptance scope: recovery unit tests, TypeScript compilation/application build, production-backend isolation, browser project recovery, full protected-studio recovery, safe transaction/import retries, duplicate transaction prevention, backup/restoration/rollback and synchronization reliability. Complete, integrate, test, correct and accept before proceeding to item 2. Preserve prior features; no production deployment.

### Latest verified recovery evidence
- PTG candidate `f50ebde9945eeb48cc35e39d1e63fcdc29c3cf9e`: [complete authenticated protected editor recovery](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46805197104) and [PTG/MegaPost browser regression](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46805197107) both passed. The full private MegaFrame and MegaFlyer packages restored actual editor state across independent browser contexts using real local Auth, an opaque MessagePort and encrypted server backups. Production delivery endpoints were not exercised.
- PTG candidate `de56a1f322b0e1c190b3cb0fbf1db920c8c2a319`: extended the real Auth test to the actual candidate launchers, their non-extractable signing keys, digest checks, sandbox mount, manual encrypted backup and retrieval controls and session-revocation lock. The delivery network relay is a fixture forwarding to real isolated Auth/proof services; it is not a production gateway or a deployed hosted test. [Launcher test](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46806141800) is not yet verified complete at this checkpoint.
- Production hosted delivery controllers inspected read-only (MegaFrame v9 and MegaFlyer v12). No release pointer change, secret extraction, source publishing or production package upload. Hosted cutover tests must remain a separate authorized release gate.

No production deployment or database writes. Item 1 remains open until the outstanding candidate validation and isolated release compatibility gates have been resolved.

### Launcher test follow-up
- The previous launcher runs (46806141800 and 46806608599) passed both real Auth/vault recoveries, both full editor recoveries, and actual MegaFrame launcher digest rejection, backup/retrieve and revocation. MegaFlyer launcher locked during startup because the harness did not supply its protected operations endpoint. This was not proof of a production editor defect.
- PTG candidate `c134784365ba98db8320e564ee383a5a3c1dd94e` supplies an isolated protected-operation relay: consume actual one-use signed proof, return an explicitly denied synthetic operation with valid rotated challenge, and report early launcher lock diagnostics. No application permissions or production endpoints changed. [Rerun](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46808562828) is in progress. Item 1 remains open; the existing item 2 read-only data quality review is not yet accepted or modified.

- Launcher rerun 46808562828 passed both studio Auth/vault and full editor recoveries plus MegaFrame launcher recovery, but MegaFlyer correctly locked when the photo-service permission request was blocked. Candidate `83186de45e60c618e36c4122fd1e6edc9c9e2d57` extends the isolated signed relay to the exact photo endpoint and its preflight, denying synthetic photo access while rotating the real proof. [New isolated regression](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46815659954) must pass before acceptance. No production network calls or production changes authorized.

### Candidate acceptance decision — item 1
Both latest PTG runs passed (46815659954 and 46815659996). Combined with the prior successful PostgreSQL 16/17 restore, recovery receipts, integration and actual authenticated launcher/editor tests, item 1 is accepted at the isolated candidate level. Following the owner's approved streamlined execution approach, exact hosted release compatibility and authorized cutover checks remain explicit item 20/release gates. No assertion of production acceptance. Proceed to item 2, completing genuine gaps and focused tests before moving on.

### Item 2 focused development evidence
- Candidate `a914399dd0599beaf7719830faa6a85f7833943a` adds missing customer names, missing detail lines, invalid quantities/targets, inventory/serial inconsistencies and daily detail-vs-summary reconciliation signals to the existing data quality queue. Persistent branch-scoped correction cases now support authorized assignment, status, confirmation of source correction, optimistic version checks, immutable audit records and a saved-case register (including cleared detector flags). Connected source checks flag recorded promotion-date overlaps and expose incomplete receipt plans only to authorized dealer admins. No source business record is automatically altered.
- [Sales Tracker analytics/UI](https://github.com/kzamora19/branchline/actions/runs/46819206291), [PostgreSQL 16/17 review case and source checks](https://github.com/kzamora19/branchline/actions/runs/46819206234), and [workspace shell](https://github.com/kzamora19/branchline/actions/runs/46819206221) passed. Latest cross-application workflow 46819206270 is not yet verified complete.
- Read-only Sales Tracker schema inspection found no verified acquisition-cost field; cost coverage is explicitly unavailable rather than fabricated. Track integration of verified acquisition costs and resulting missing-cost flags under item 7; dealer-wide incomplete import assignment/reconciliation and cross-app promotion source reconciliation under items 12–13. These dependencies are not claimed complete. Candidate core is verified; full item 2 acceptance awaits dependencies in the final register. No production modification or deployment.

### Item 3 focused development evidence
- Branchline candidate `a2196d7099599a01725979484ca31a08d165e7cb` adds opt-in, credential-free same-origin HTTP HEAD checks with timeout and latency, observed local service-result timestamps and stale labels, browser network/storage observations, suggested remediation and sanitized diagnostic JSON export. No probes open/reload apps or write records. Sales Tracker records real profile/data/inventory request outcomes rather than render timestamps, and labels synthetic demo data accurately.
- PTG candidate `00f286010e0d9a4ca0f5118ed46ce11f5515c131` reports auth and data request outcomes for PTG, MegaPost and Data Desk. MegaFrame `d7a536810dbd718428d4644fdc70615b045648e9` and MegaFlyer `b77260249e32ad54050e7d8bf971aa10a04fdfb8` report protected launcher proof/lock outcomes without exposing editor data or weakening auth.
- [Health UI regression](https://github.com/kzamora19/branchline/actions/runs/46822832876), [shell](https://github.com/kzamora19/branchline/actions/runs/46822832838), [database](https://github.com/kzamora19/branchline/actions/runs/46822832818), [PTG/MegaPost](https://github.com/kzamora19/first-megasaver-ptg/actions/runs/46822686787), and all five Studio candidate checks passed. [Cross-app run](https://github.com/kzamora19/branchline/actions/runs/46822832858): success at checkpoint.
- Local observations are not global uptime, server database storage, backup scheduling or overall synchronization metrics. These sources are explicitly unavailable; privileged server metrics and hosted cutover checks remain final-release dependencies rather than guessed values. Core item 3 verified; proceed to item 4. No production changes.
