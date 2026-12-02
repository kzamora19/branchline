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
