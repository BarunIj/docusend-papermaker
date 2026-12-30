# Measure workspace operations

Open **Service health** as an administrator. Use a room operation first, choose that service, a 1–60 minute interval and the availability target. Inspect the report, download its JSON, acknowledge it, and archive the window. Prior imported windows require separate validation before use.

## What gets counted

The server measures authenticated calls after the team rate check. Service names come from registered features. No headers, request fields, document IDs, addresses, raw URLs or exception text are recorded. One successful new mutation counts as one unit. A replay counts as a request and zero units. A missing collector logs a fixed warning and never changes a committed response.

A period includes its start and excludes its end. Client errors and telemetry queries do not affect the measured budget. The snapshot uses every observed eligible request for the 95th percentile and cumulative duration buckets. It retains an approximately 10% sample plus every server error, request at or above 500 ms and multi-unit anomaly. Error budget remaining is the fraction of allowed failures left, clamped at zero. No traffic, over 7,200 observations or an unknown service gives no report. The daily cleanup runs in small opportunistic batches. Arrange a scheduled retention sweep for inactive teams.

A server operation can return an integer `units` count from its write handler. The default is one per committed change. Reads, failed writes and receipt replays cost zero. The endpoint never reads this count from the request. Every charge above one retains a trace. A negative, fractional or out-of-range charge aborts the transaction. The cooldown can still open if span storage fails.

## Directory sync

Select `directory-sync` to inspect the SCIM settings route. Only active, unblocked administrators can enter the collector. Replacement and deletion first verify that the selected directory belongs to the authenticated team and product. A successful creation or removal costs one unit. Replacement counts both committed changes. If creation succeeds but removal fails, the report includes one unit and a server error. Check the two connections before attempting another replacement. A Jackson outage can leave the empty settings screen available. That response still records a 503 for the service budget.

The route queues only the method, status, measured duration, units, sample decision and timestamp under the verified team. Each batch contains at most 256 events for one team. The server registers the write with the request lifetime and flushes on the next event loop turn. A hard stop or failed database write can lose a batch. This diagnostic stream cannot be used as a billing ledger.

### Check the CPU budget

Use a quiet Node process with the disposable PostgreSQL test configuration. Run `node --import tsx --test tests/workspace/directory-telemetry.bench.cjs` outside coverage instrumentation. The benchmark compares Node process CPU for 2,048 authenticated GETs without the collector to the incremental CPU of recording 2,048 observations in eight bursts. It includes scheduling and the application work to persist the batches. It checks the number of stored rows and the 1.5% limit. Sessions and Jackson are local test doubles. PostgreSQL server CPU, idle traffic with single-event writes, provider latency and deployed traffic are outside this measurement. Check those separately before rollout.

## Deployment and recovery

Back up the database and reconcile unmatched team identifiers before applying the forward migration. Generate the Prisma client. Configure the same private WORKSPACE_EVIDENCE_SECRET on all application workers. Preserve the key securely with backups. Changing it without a verified transition invalidates previous reports. The room service also needs its own VDR_AUDIT_HMAC_SECRET.

Both v2 routes use the authenticated workspace. Submit JSON with schemaVersion 1, an Idempotency-Key and the selected team. A lost response can be retried unchanged. Reload on a 409. After five service failures in 30 seconds wait for a 15-second cooldown. The multi-tier room service keeps its own circuit. Observe error and storage rates under expected traffic before enabling a production collector. No third-party telemetry is sent.

To roll back, drain writes and revert application replicas together, keeping the tables and receipts. Restore from a verified backup only if data restoration is necessary. Use a disposable database to run the telemetry unit, workspace and directory suites and test collector outage, wrong-team access, a failed receipt, stale edits, tampered results, retry, export and workspace switching. Run the complete comparison against main.
