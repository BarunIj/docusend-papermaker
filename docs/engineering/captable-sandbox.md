# Ownership scenarios

Workspace administrators can keep private financing scenarios in an unfrozen room. Each list shows at most 25 recent active models in the first 100 available rooms. Switching administrator or team changes the list. Archiving removes a scenario from the active list and retains the signed usage history. This is a sensitivity model. It does not change company ownership or issue shares.

## Reconcile the numbers

- Enter an ISO date, positive whole fully diluted shares, USD amounts and percentages with up to two decimal places. The pre-money pool is already included in the share count. There is no additional top-up, liquidation preference, conversion or debt.
- Add the new investment to the pre-money valuation. Divide the investment by this total for investor ownership. Scale the pool by pre-money value divided by post-money value. Assign the displayed residual to existing holders. The three displayed shares sum to 100.00%. Divide pre-money value by diluted shares for the price per share.
- Use decimal half-up arithmetic. Show eight places for price, two for USD and percentages. Compound the starting annual recurring revenue for each of three years at the same growth rate. Multiply each displayed year by the assumed margin to calculate gross profit.
- At $10 million pre-money, $2.5 million additional investment, one million shares and a 10% pool, check $12.5 million post-money, 20% for investors, 8% for the pool and 72% for existing holders. At $1 million ARR, 50% growth and 80% margin, year three yields $2.7 million gross profit.
- Export totals rechecks membership, owner, version, room, recalculated values and signed event. CSV contains only static labels and numeric totals. Compare the file to the values above. No sheet, free text, actor ID, formula or file URL belongs in it.

## Operation and recovery

1. Back up existing tables. Join each model to Team and check each event against both its model ID and team ID. Repair orphaned and conflicting legacy rows from source records. Leave ownerId null for unknown owners. Do not infer owners from team membership. The event constraint upgrade is transactional.
2. Set the same dedicated CAPTABLE_SANDBOX_SECRET on all replicas. Protect and back it up. Key replacement without migration prevents verification. Run both workspace suites and the original service suite on PostgreSQL 16. Reapply the migration ledger, check drift and compare the downloaded file after a reload.
3. A model revision, signed event and request receipt commit together. Retry an interrupted save with the original Idempotency-Key and body. A stale version or conflicting key returns 409. Refresh before editing. An integrity failure requires checking the retained inputs and signed event against backup. Do not regenerate signatures from an untrusted record.
4. Disable new writes before rollback and keep event, model, owner and receipt data. Roll back the application first. Restore from a verified backup into a separate database for reconciliation. Only reopen export after the expected totals and cross-team rejection tests pass.

## Room tiers

Apply the [room policy](multi-tier-vdr.md) before this feature. A frozen policy allows the owner to read existing models and export verified totals. Creating, editing and removing scenarios remain blocked until reopening. Archiving the room hides its models and denies direct export. Reopening restores access subject to the original ownership checks. Rehearse this transition with one saved scenario and verify that denied operations leave its revision and usage event count unchanged.
