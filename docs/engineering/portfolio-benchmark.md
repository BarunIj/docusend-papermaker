# Portfolio benchmarks

This comparison is private to an administrator's own workspace. Choose a deck with a current primary PDF, one contribution per room and document. Select the sector, funding stage and whether the deal closed. Close status is administrator reported. The server derives every numeric input from permitted reading events. It never accepts a client-provided sample size, percentile or baseline.

Only pages with at least three verified non-staff readers in the past 30 days count. Sum the mean dwell per eligible page for each deck and cap a single contribution at 1,800 seconds and 200 slides. The workspace considers up to 200 attachments. A stage and sector pair needs 20 distinct eligible rooms. The closed-deal baseline requires 20 eligible closed rooms independently. The median and 75th percentile use linear interpolation. Reading access and the current revision are checked on each query. If a reader loses access or a file is replaced and eligibility drops below 20, results disappear. Refresh the contribution after reviewing the replacement. Withdraw a room to remove consent, recompute the group and clear an undersized aggregate in one transaction. Changes to stage, sector or closing outcome require withdrawal and a new opt-in.

## Deployment and rollback

Back up the database. Confirm the original 07800 migration has not been applied. Its incomplete anonymous block fails on PostgreSQL with SQLSTATE 42601. If recorded failed, inspect and reconcile any partial objects before marking that failed attempt rolled back. A site with a separately repaired and applied migration must retain its applied checksum and reconcile the history before running the new forward migration. Find and resolve orphan teams and usage records whose cohort belongs to a different team before adding the compound key. Leave unverified older aggregates outside the new namespace.

Use the same private WORKSPACE_EVIDENCE_SECRET as the investor reading feature. Configure INVESTOR_PAGE_MEASUREMENT_ENABLED on the reading service and verify three eligible external visitors before activating. Test 19, 20 and 19 rooms again. No cross-tenant pool is created. Benchmark data stays inside the workspace. To roll back, stop enrollment, revoke contributions, deploy the previous build and retain receipts and constraints. Observe the workspace retention policy for derived data.

## Optional view telemetry

External capture is disabled by default. Only after workspace consent, set PORTFOLIO_TELEMETRY_TEAMS to an explicit comma-separated list of team IDs, PORTFOLIO_POSTHOG_PROJECT_KEY to the US project key and PORTFOLIO_TELEMETRY_SECRET to a separate random secret of at least 32 characters. Remove a team from the list to stop capture. Respect DNT and Global Privacy Control.

Only successful administrator reads with at least one eligible comparison emit portfolio_benchmark_viewed. Count distinct pseudonyms per UTC week beginning Monday. They rotate weekly and differ between workspaces. Do not interpret the count as a retention percentage without an independently measured denominator. No room, document, deal, sector, reading metric or customer IP is included. Delivery is best effort outside the database transaction. The signed internal usage ledger remains authoritative.
