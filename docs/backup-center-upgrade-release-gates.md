# Backup Center upgrade release gates

This candidate contains folder-ID routing, opt-in organization-aware backup egress guard, per-project capture checkpoint reporting, separate destination timestamp comparison, and metadata-only egress reporting.

## Current verified migration
The owner reported successful post-move DriveSync and SHA-256 fetch checks for all four previous full sets. The manual full capture on 2026-12-08 completed successfully; its four Vault registry manifests and nine private Drive files matched the uploaded Drive ledger by provider-reported SHA-256 and size. These are ciphertext checks, not a new isolated restore.

## Local restore rehearsal
From an approved candidate worktree on the enrolled BitLocker-protected Windows PC, run the helper `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup-vault-prepare-drive-restore.ps1`. It requires the runner to be idle; by default selects the last successful four-source manual full run, verifies its exact manifest hashes against the local Drive ledger and downloads all four sets to a new encrypted-volume folder. If a later scheduled run has replaced last-run.json, use the explicit four manifest hashes from the trusted registry with the helper's ManifestSha256 parameter in an approved PowerShell process. It prints the encrypted input root and a combined checksum handoff. It does not restore anything.

Then use the existing backup-vault-restore-local.ps1 launcher, with the printed input root/handoff, offline key file, fresh local-only Supabase workdirs and protected output root. Follow the existing backup-vault-setup.md restore instructions. Keep the private key and its passphrase local; never send either to chat, GitHub, or the hosted databases. Require DATABASE_AUTH_STORAGE_MATCH for each exact manifest. Preserve the reports and mark the exact Drive sets restore-verified only after successful local verification.

## Dedicated Google OAuth client migration
The shared rclone client ID retirement is a separate urgent continuity risk. See https://rclone.org/drive/#making-your-own-client-id and https://rclone.org/drive/#scope. The owner must create a Desktop OAuth client in Google Cloud, enable Drive API, configure the consent screen and authorize the intended personal Drive account locally. Avoid a testing-mode token that expires after seven days. Do not paste secrets into chat or GitHub.

The existing remote uses drive.file, which is app-specific. A new OAuth client may lose access to files created by the old client. Do NOT rerun the existing EnrollDrive action: it creates a name-based root and can replace the existing config. Keep the old encrypted config and DPAPI secret intact; stage the new identity in a separate encrypted configuration. Confirm correct account and test read-only access to the existing pinned vault ID, exact ledger and all four verified manifests and encrypted file hashes. Do not create a new empty vault or reset the ledger. If the new drive.file identity cannot see the original vault, stop. Any broader Drive permission requires an explicit owner security decision and independent access checks; folder-ID routing alone does not restrict OAuth scope. Do not revoke the old token until the new route is proven and rollback available.

## Deployment gates
1. All current-head synthetic workflows pass, including SQL authorization and Windows syntax/self-test.
2. Review actual usage and billing periods for both source organizations and the Vault/staging organization; no increase in backup budget without headroom review. Keep existing combined guard unless the owner-reviewed local policy is installed.
3. Verify isolated recovery of the new sets.
4. Review branch diff and production baseline; apply tested metadata-only schema changes to Sales Tracker, deploy UI with normal cache/version release procedure and update private runner scripts while idle under the runner mutex, retaining local rollback copies. Do not overwrite the pin sidecar, encrypted configs, recovery key pin, ledger, logs or tasks. Validate old clients remain compatible and admin-only reporting. No additional production capture is required for development tests.
5. Confirm live status, checkpoint reports, egress snapshot and separate destination status; preserve all sales, inventory, customer and project data.

## Code-only runner installation
After the release gates are satisfied and the exact candidate head has passed CI, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup-vault-install-upgrade.ps1 -ReviewedCommit <40-character-reviewed-commit>` from the reviewed local worktree. It validates the checkout, BitLocker, installed folder pin, idle task-owner identity and syntax, then uses the runner mutex and a temporary task pause to replace only the four reviewed scripts. Previous code is retained in a dedicated rollback directory; task enabled state is restored in the finally path. It does not enable a new egress policy, request a backup, migrate OAuth, or change database schema. Do not use it as a substitute for the live recovery and usage review.
