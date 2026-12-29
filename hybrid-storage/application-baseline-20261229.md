# Hybrid migration: current application source baseline and route evidence (2026-12-29)

**Release hold.** Source inventory and dry-run evidence only. No app routes were mounted, no production data was copied, and no storage references were changed. This inventory establishes application entry points, not authorized source-object mappings or observed browser acceptance.

## Pinned repository source snapshots

| Repository | Source ref / commit | Independent GitHub workflow evidence |
|---|---|---|
| kzamora19/branchline | main `9b6b9a3723644f93d8ad1eec9d73cf482d8ef935` | Branchline application hub checks succeeded on push. Public release manifest labels Web release 2026.12.29.1; byte-for-byte live asset check remains pending. |
| kzamora19/first-megasaver-ptg | migration/github-pages `a3aaa58701f9bbf992111352c19430f3a66c3736` | Deploy GitHub Pages succeeded on push. The repository's default main is an earlier scaffold/inventory, not the application delivery source: do not integrate against it. |
| kzamora19/megaframe-studio | main `13635195b9f1675551c9564df5655346a3e5aa25` | Build, verify and publish MegaFrame to GitHub Pages succeeded on push. Protected delivered bundle digest and hosted authorization still require separate verification. |
| kzamora19/flyer-studio | main `7a839249cb0676b79a89261bda46fc8e15f3497b` | Deploy Flyer Studio to GitHub Pages, UI regression, candidate private package and editor regression succeeded on push. Protected delivered bundle digest and hosted authorization still require separate verification. |

Draft #144 was reconciled with current Branchline main via source-only PR #146 INTO THE FEATURE BRANCH, not main. The resulting draft commit `175db1e1708558f693a7ce71e18133b8e350fea7` is zero commits behind that main and preserves all 54 hybrid files. All seven application/release paths added by the three main commits match the exact main blob SHA. The hybrid dry-run policy succeeded after synchronization. The main branch and all other application repositories were not modified by the synchronization.

## Seven application entry points and integration boundaries

Evidence from Branchline `branchline-applications.js` and `apps/persistent/shell.js`, PTG Pages-source files, and studio editor/launcher source. Hosted routes must still be authenticated and release bytes independently verified. Existing role/resource policy remains the authority; a menu entry or a client-chosen scope is not authorization.

| Application | Source entry / approved delivery route | Integration boundary and requirement |
|---|---|---|
| Branchline (formerly PTG) | PTG Pages `app/page.tsx`, `/first-megasaver-ptg/` | Existing ClientSessionGate and PTG backend. File routes must verify real session and resource permissions through server-side PTG authority; catalogue/prices/branch records remain PostgreSQL. |
| Sales Tracker | Branchline `index.html`, `auth-app.js`, `/branchline/` | Preserve its existing separate account and branch authority; importer source files may use private operational storage only after exact resource mapping. Sales/inventory/customer writes stay transactional. No blanket PTG token reuse. |
| MegaFrame Studio | PTG `app/studios/page.tsx`, `/first-megasaver-ptg/studios/?studio=megaframe`; MegaFrame editor `index.html`, `editor.js` and protected `/megaframe-studio/studio/` | Keep PTG protected studio entry, verified one-use proof and encrypted owner project contract, existing offline save/retrieve, old readers and protected editor bundles. Do not use the public editor as fallback. |
| MegaFlyer Studio | PTG `app/studios/page.tsx`, `/first-megasaver-ptg/studios/?studio=flyer`; Flyer `site/studio/index.html`, protected `/flyer-studio/studio/` | Same protected launch and current explicit owner/resource ACL; photo/assets/templates/projects retain revisions and legacy reader. Keep protected release bundles in authenticated delivery path. |
| MegaPost Studio | PTG `app/studios/megapost/page.tsx`, `/first-megasaver-ptg/studios/megapost/`, `template-manager.tsx` | Personal templates use account-scoped device IndexedDB; shared-library publication is separate. Do not sweep browser storage or silently upload personal drafts. Preserve local personal templates, export/restore, and shared-library ACL; migrate only mapped approved shared assets and eligible files. |
| Data Desk | PTG `app/data-desk/page.tsx`, `app/data-desk/batch-import.tsx`, `/first-megasaver-ptg/data-desk/` | Existing server-authorized import operations, including Sales Tracker tools and approved PTG imports, must preserve existing transaction/approval semantics. UI accepts original Excel/CSV files, with a limit of 80 sources/160 MB combined and 20 MB per source. Preserve original binary for approved retention; do not convert PostgreSQL data to spreadsheets or presume unsaved client files are existing storage objects. |
| Branchline Workspace | Branchline `apps/index.html`, `apps/persistent/index.html`, `apps/persistent/shell.js`, `/branchline/apps/persistent/` | Navigation/session shell only for the listed routes. Existing application directory explicitly does not forward access tokens or passwords. Never synthesize a privileged shared token or use navigation to authorize assets. Identify any actual workspace-owned files by reference before adding file routes. |

Verified PTG source clients `lib/ptg/auth-client.ts`, `lib/ptg/edge-api.ts`, and `lib/ptg/edge-assets.ts` carry both an Auth bearer session and PTG application-session identity where present. Integration must continue checking these server-side and binding the existing actor, role, branch, session and revocation state. Do not publish credential values or broaden access to create a shared file gateway.

## Remaining per-resource and release gates

1. Reconfirm published artifact source hashes and all four source revisions immediately before any eventual release; any moving production branch requires revalidation.
2. Map every eligible existing storage object to its real app, source version, authoritative owning record, ownership/scope and visibility. For client-only or unsaved files use explicit owner-approved import/export or leave in place. Exclude backup vault, protected editor bundles, and public branding that requires separate delivery design.
3. Implement app-specific trusted server routes, conditional legacy read fallback and new-write routing behind disabled-by-default flags. Workspace must not participate as an authorization authority. Actual seven-app authenticated and role/performance acceptance is not certified by this inventory.
4. Complete separate non-expiring production-appropriate operational credential lifecycle, actual copy-only production migration with independent byte/readback and reference parity, and current encrypted recovery plus rollback rehearsal. Avoid full-Drive scopes and do not reuse backup credentials.
5. Recovery v4/v5/v6 remained in the EMPTY isolated stage, no production backups opened; latest v6 failed during port replacement and root cause requires workstation evidence. Keep all release and deletion gates held. No production deployment or data deletion.

This document intentionally does not contain account IDs, folder IDs, source object locators, keys, tokens, backup file paths, or private production data.
