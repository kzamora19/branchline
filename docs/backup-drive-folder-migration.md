# Google Drive vault folder migration — private runner cutover

The current enrolled rclone identity has drive.file scope. Do not re-enroll or broaden access just to reorganize the vault. Do not pin a newly created empty folder: the ledger intentionally skips already-uploaded sets.

## Prepare (no remote changes)
1. Review the candidate and run the synthetic tests, including `node --test tests/backup-vault-drive.test.mjs`. Run from a reviewed checkout on the existing signed-in backup computer, in elevated PowerShell as the enrolled task owner.
2. Obtain the **existing** Branchline Backup Vault folder ID from its Google Drive URL (personal account). Verify the new parent is the intended Branchline Workspace / Backups folder. The ID of the new parent is NOT the vault ID.
3. Run ` .\scripts\backup-vault-pin-drive.ps1 -FolderId '<EXISTING_VAULT_FOLDER_ID>' ` (without the leading space). It holds the existing global runner mutex, compares the legacy and pinned remote registry content and size/count using the existing encrypted rclone enrollment, and atomically installs the reviewed module and local folder-ID sidecar. Require the DRIVE_PIN_PREPARED message. No capture, deletion, task modification or remote movement happens in this step. If this fails, stop: the legacy configuration remains in place.
4. Confirm the installed route still works with the existing DriveSync status and verify a downloaded known full set against its trusted manifest checksum. No production restore. Do not enable retention as part of the migration test.

## Cutover
5. Ensure neither scheduled backup nor Backup Now is running; temporarily disable the two existing tasks for the short remote move, recording their previous enabled state. Do not stop an active capture. Move the entire existing Branchline Backup Vault folder into Branchline Workspace / Backups using the same personal Google account. Preserve its folder ID and children (sales, ptg, megaframe, flyer, registry). Do not copy, merge, rename or reset ledger data. Leave the older Central Studio Backups folders untouched until independently inventoried.
6. With tasks still disabled, verify the pinned folder ID, registry, remote size/count and trusted downloaded file checksums using the enrolled runner. Check both Drive and Supabase recovery registries. Re-enable only the tasks previously enabled. The automatic schedule stays unchanged.
7. Request a manual full backup through Backup Now, subject to its existing egress guard, and verify each of the four new captures appears in both destinations; a successful Supabase capture alone is not evidence of a successful Drive upload. Run isolated recovery verification for the new set(s), never against production. Record actual outcomes.

## Rollback
If post-move verification fails, move the same vault ID back to its original parent, verify the old path, remove only the local pin sidecar and restore the previous module from the .pre-drive-pin-* copy while holding the runner mutex and with both tasks idle. Re-enable the previous task state after verifying the old route. Do not remove any backup sets or modify the ledger. Never expose local secrets or the recovery private key.

The configured Drive storage budget is independent of total account quota; review budget and retention separately rather than silently changing policy.
