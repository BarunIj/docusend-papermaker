# Folder and file permissions

For F07, the earlier F08 workspace link remains stable. Open the admin tool and choose an existing restricted viewer group without manually managed permissions. Folder rules compile into the same controls used on viewer links. A deny takes precedence over any descendant grant. A more specific positive rule can narrow downloads. Remove a rule to restore inheritance. Group membership and link settings still apply.

Every edit uses the current signed layout, rule set, controls and revision. Moving or deleting a folder or file removes managed grants for the affected room in the same transaction. After a hierarchy edit, review and remove stale rules, then explicitly grant access again. Existing manual controls and allow-all groups are excluded. Limit each room to 500 items and 64 ancestor levels. The workspace lists 100 groups.

Back up the database. Check for orphan teams, manually assigned control IDs beginning with rebac- and incompatible policy data. Resolve these before applying the team key and move triggers. Leave unverifiable imported tuples unbound and recreate from confirmed authority. Supply the same private WORKSPACE_EVIDENCE_SECRET on every replica. Smoke-test with a restricted group and an external viewer. On rollback revoke managed permissions through the tool first, retain the triggers and audit rows and roll the app back. Do not restore grants from stale exports.

The tool compares signed rules with the viewer controls stored in the database. Returning a moved file to its former folder does not restore revoked access. If the controls are missing or differ, the tool reports stale permissions and blocks new grants. Removing a stale rule cannot restore another withdrawn grant. Remove stale rules before explicitly granting access again.

## Permission invalidations

The folder permissions feature is F07 in issue #10. The original F08 route name stays available for existing clients. Migration 20261220000803 adds the delivery queue. Back up the database before applying it. The application writes an invalidation in the same database transaction as the policy, effective viewer controls and request receipt. The signed notice contains no filenames, links or grants. A recipient must reload current authority before it acts.

Run one scheduled invocation per configured team with Node 24 and the normal private database connection. Supply WORKSPACE_EVIDENCE_SECRET from the application, REBAC_TEAM_ID, a trusted REBAC_WEBHOOK_URL on HTTPS without credentials, query or fragment, and a separate REBAC_WEBHOOK_SECRET of at least 32 characters. Keep each team bound to one destination. Deliver only to a receiver authorized for that team.

```bash
node --import tsx workers/rebac-outbox.cjs
```

The command drains up to 20 batches of 500 per invocation. Schedule it at subsecond intervals for low latency. A live lease blocks a second worker on that team for up to 30 seconds after an interrupted attempt. Other teams continue independently. Failed batches use exponential jitter and a two-minute cooldown after five attempts. At eight attempts the affected events enter the dead-letter queue. An expired eighth claim is quarantined by the next scheduled invocation, even if a process exited before acknowledging it. The permissions panel shows the latest delivery state on refresh. Inspect failed event IDs by team and repair the receiver before replaying one with the same configured identity.

```bash
node --import tsx workers/rebac-outbox.cjs replay "$EVENT_ID"
```

If an acknowledgement is lost, the worker retries the original batch before claiming later notices. New arrivals receive a separate batch key. Both requests together are limited to 500 events per delivery call. An expired or partly reassigned lease rolls back the entire receipt. Keep individual event IDs so that operator replays remain safe.

Verify the hex HMAC-SHA256 in x-rebac-signature over the millisecond x-rebac-timestamp, a dot and the exact CloudEvents batch body. Enforce timestamp freshness and team binding. Deduplicate each CloudEvent ID in the receiver transaction. Acknowledge only committed events, returning a 2xx response with the hex SHA-256 of the entire request body in x-rebac-receipt. A lost acknowledgment causes a redelivery. Use the event ID for deduplication because the set of events in a retry may change.

The authenticated administrator snapshot includes the latest delivery ID for the selected group. GET the same route with teamId and delivery as query parameters and Accept set to text/event-stream to follow progress. The server rechecks authorization for each update, ends the stream at a terminal state or after six observations and never returns the receiver URL. For rollback, stop dispatch, retain queue rows and keep the authoritative access controls installed.

When the workspace circuit is open or the policy store is unavailable, both routes return HTTP 503 with a correlation ID and explicit deny-only permissions. Do not reuse a cached grant or interpret this as a committed edit. The client hides old data and retries a pending command with the same key. A transient failure does not delete previously committed permissions. Delivery retries remain in the durable queue.
