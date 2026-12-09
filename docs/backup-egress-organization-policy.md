# Organization-aware source egress (candidate)

Supabase's uncached egress allowance is organization-wide. Production A contains sales/PTG; Production B contains MegaFrame/Flyer. The Backup Vault is in a separate organization with staging. The existing combined backup-only budget remains the default until an owner-reviewed local policy is present.

## Read-only preview
On the enrolled Windows computer, from the reviewed candidate worktree, run the candidate module with `org-preview <installed-runner-root>/logs/measurements.jsonl`. It reports projected monthly backup egress per production organization and rolling measured capture egress plus the next complete/database capture. This does not touch production, change the schedule, or activate a policy.

The preview uses a maximum of 3,000,000,000 bytes per source organization (60% of the published 5 GB uncached quota, conservatively using decimal GB). This is not actual billing usage; the local logs do not capture all normal application traffic, failed capture attempts, or other activity. Do not interpret this estimate as a guarantee of free-plan availability.

## Activation gate
Review each organization's current billing-cycle uncached egress, billing-cycle dates, other application traffic and projected headroom in the Supabase Usage dashboard. Review the vault/staging organization's usage separately. Set a budget for each source organization no higher than the preview cap and low enough to reserve sufficient application and retry headroom. If there is insufficient headroom, do not activate higher limits; reduce backup transfer/frequency only through a separately validated plan.

Only after tests and usage review, install the reviewed planner atomically with the runner idle and preserve a rollback copy. The opt-in file is `config/source-egress-policy.json` beside the existing private runner config (never in Git). Format:
```json
{"format":"branchline-source-egress-policy-v1","approval":"OWNER_REVIEWED_ORGANIZATION_USAGE","budgets":{"productionA":3000000000,"productionB":3000000000}}
```
The numeric example is a ceiling, not an approved value. Use the measured/reviewed amounts. A missing policy preserves the original combined guard; invalid or unapproved policy fails closed. Both planner and runtime guard consume the same local file. Per-organization caps cannot borrow from each other. The vault egress and storage/retention safeguards remain unchanged. Monitor billing usage regularly and adjust the budget downward as needed; actual provider usage is not available via this runner's measurement file.

No additional production capture is needed for preview. No credentials are needed. Do not overwrite the existing private runner or enable the policy before confirming current organization usage. To roll back, with the runner idle, restore the previous planner and remove only the opt-in policy file; preserve all backup sets, measurements and recovery ledgers.
