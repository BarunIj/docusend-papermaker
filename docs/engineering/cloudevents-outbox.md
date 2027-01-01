# F13 · Workflow delivery

Back up and migrate before enabling DOCUSEND_WORKFLOW_TARGETS. Supply a server-owned JSON array of distinct HTTPS destinations with stable name and url properties. Use only trusted endpoints approved to process all configured workspaces. Never reassign a consumer name. Remove URL fragments, including an empty trailing `#`, because receivers never see them. A literal hash in a path must be encoded as `%23`. Set DOCUSEND_CLOUDEVENTS_SIGNING_SECRET independently of the authentication secret. With targets unset, new links work without outbound delivery.

A committed first link produces a CloudEvents 1.0 envelope in the same PostgreSQL transaction. An administrator can also queue a specific owned live link from Workflow deliveries. The API accepts POST with linkId and an Idempotency-Key. An administrator may PATCH a terminal event with id and version to retry failed consumers only. No client can mark an event delivered. Browser status shows the most recent 50 records.

Run the bounded worker from the repository root on an interval, using the same database, secret and destination configuration as the server.

```sh
node --import tsx workers/publish-workflows.cjs
```

Verify the HMAC-SHA256 hex digest of the raw request bytes in X-DocuSend-Signature. Durably deduplicate Idempotency-Key at the receiver before committing a side effect. Return 2xx only on a committed receipt or a known duplicate. A crash after delivery can resend the same HTTP request. The worker uses a 30-second lease and a five-second request timeout. Three attempts per consumer use bounded jitter. Check dead letters and provider capacity before replay. A missing destination will exhaust its retries. Stop workers before reverting the application. Drain or archive the queue and retain its event and delivery rows for reconciliation.

The workspace API accepts contract version 1 and excludes expired links. When configuration or storage fails, HTTP 503 reports an unconfirmed publication. Retry the original request with the same key after restoring service. Outbound outages leave per-consumer deliveries durable. A successful enqueue is not proof of receipt.
