# Private catalog classification synchronization

The owner-controlled encrypted runner already holds pinned database connections to Sales, PTG and Backup Vault. The standalone script reuses them without introducing browser credentials, sharing tokens between projects, or modifying backup tasks.

- Preview: `node scripts/catalog-classification-sync.mjs --preview`
- Apply: `node scripts/catalog-classification-sync.mjs --apply` with the owner's existing private-runner credentials loaded and `BRANCHLINE_CLASSIFICATION_SYNC_ENABLE=OWNER_APPROVED_PRIVATE_RUNNER`.
- The script requires healthy verified Sales recovery coverage, bounds the correction to at most 500 records by default (maximum configurable 2000), and accepts only exact-barcode consistent PTG evidence. The database repeats conflict/stock checks under lock and audits every correction.
- An empty safe plan is a successful no-op. Uncertain results must be reconciled against the private repair audit before retry.
- Source lookups use read-only PostgreSQL sessions; prices, quantities and serials are excluded.
- Preview and apply are separate execution modes; each apply rebuilds a current bounded plan. Do not run this from public CI or save credentials in this repository.
- The separate Windows runner uses the existing DPAPI files, requires verified BitLocker protection, and shares the Backup Vault mutex to avoid overlapping work. It registers only its own daily 06:00 local-time task, after a successful read-only preview. No backup task is modified.

## Private runner installation

After the PR is merged, update the local Branchline checkout. Copy the two new files into the existing private runner's scripts directory (do not replace or copy any credential files). Run from the root of the updated checkout in an elevated Windows PowerShell, using the same Windows account as the existing runner.

```powershell
$dest = Join-Path $env:LOCALAPPDATA 'BranchlineBackupRunner\scripts'
if (-not (Test-Path -LiteralPath $dest -PathType Container)) { throw 'Existing runner scripts directory not found' }
Copy-Item .\scripts\catalog-classification-sync.mjs, .\scripts\catalog-classification-runner.ps1 -Destination $dest
& (Join-Path $dest 'catalog-classification-runner.ps1') -Mode Preview
```

If the existing runner is in a different directory, use its actual installed scripts path. Review the preview counts. Then use a new elevated PowerShell window for registration (same account):

```powershell
$runner = Join-Path $env:LOCALAPPDATA 'BranchlineBackupRunner\scripts\catalog-classification-runner.ps1'
& $runner -Mode Register
```

Windows prompts locally for the sign-in password, not the PIN. Use `-SignedInOnly` instead if running only while the account is signed in is acceptable. This is a separate recurring classification task, not a backup replacement.

`-Mode Apply` performs one immediate bounded correction. `-Mode Status` displays the task schedule and latest successful outcome; `-Mode Disable` disables only the classification task. Invoke each in a fresh PowerShell process when needed. Verify the first real scheduled execution and database audit; synthetic CI cannot establish that the Windows task is installed or working on the owner's computer.
