# Investor reading

Set the same private WORKSPACE_EVIDENCE_SECRET on all workers and enable INVESTOR_PAGE_MEASUREMENT_ENABLED=true after backing up the database, validating ownership of old events and deploying the schema. The existing reading route must accept the event. Test with a current PDF and three verified external visitors on a room link. Reports are opt-in. An eligible manager or administrator can generate, refresh or archive a report for a PDF from Investor reading. A recent end timestamp, the stored visit start and a fifteen-second ceiling bound every interval. Time shared by tabs is counted once. No address or individual trail is published.

The rolling 30-day view suppresses pages with fewer than three eligible people. The newest five reports for the first 100 accessible attachments are shown. A change in source data hides the old totals until refreshed. Larger than 1,000 matching sessions or 10,000 recent events fails explicitly. Schedule retention of old intervals under the workspace data policy. Historical unlinked rows are excluded. No data is sent to a new third party.

To roll back, disable measurement, drain traffic and restore the preceding application. Preserve the evidence key, original tables, receipts and backup. Test a revoked parent session before restoring access.

Collection and reporting accept the same current PDF, including older uploads identified only by the application/pdf MIME type. Capture checks the authenticated room, parent visit, viewer, link and document again inside the transaction. If the visit changed while the event was in flight, discard that event.

Every read checks the original signed room visit, link and reader identity against the current document visit. An archived or reassigned visit cannot keep a page above its privacy minimum. After an identity change, use a fresh verified visit. Only sessions with intervals in the current 30-day window count toward the session limit.

## Bidirectional report refresh

The optional gRPC listener uses `workers/investor-reports.proto`. Run `node --import tsx workers/investor-reports.cjs` with the application database, authentication configuration and signing secret. Bind the TLS gateway on the same isolated host. Only that gateway should have access to the loopback listener on port 3102 or INVESTOR_REPORTS_PORT. Require TLS and enforce request deadlines and connection limits at the gateway. Never expose the plaintext hop or log bearer tokens.

Use Reading.Refresh with one workspace ID in the `workspace` metadata field and one restricted bearer token in `authorization`. Send schema version 1, an attachment ID and a fresh idempotency key on each request. Only these references cross the stream. The server reads verified intervals directly from the workspace. It checks membership on every command and uses the same receipt as the REST POST. A PROCESSING message acknowledges receipt of the request only. COMMITTED returns a report ID and revision. Retrieve the aggregate through the access-checked REST GET. REJECTED carries an HTTP status and retry flag. Resolve a changed-key conflict before sending different content.

Request frames are limited to 1 KiB. The server pauses input under backpressure and respects response drain. Consumer disconnects may occur after commit. Retry an interrupted command unchanged with the original key, including when switching to REST. For rollback, stop the listener and use the REST route. Preserve the measurement and receipt tables.
