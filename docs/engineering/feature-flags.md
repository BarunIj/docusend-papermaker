# F25 · Controlled rollout

Open Feature rollouts in /docusend. Set a dedicated FEATURE_FLAGS_SIGNING_SECRET on every replica before enabling writes. Deploy the original migration and then the revision constraint. Check existing assignments for duplicate (team, flag, subject, version) and missing teams first. Reserve the @rule subject for signed R16 revisions. Archived subject-level SHA-256 assignments and their checksum helpers remain distinct from rollout rules.

Administrators choose a flag, exclusive group, first bucket and size. The signed integer interval is half-open. For example 0 plus 20 selects buckets 0 through 19. No two enabled intervals in the same group may overlap. Pause appends a new revision. There is no cross-worker cache. The server reads the newest revision on every evaluation, checks the signature and selects the current authenticated user with Murmur3, seed zero. An unknown flag returns control. A signature or storage error must leave the client on control.

An active member may GET /api/v2/docusend_papermaker/r16-feature-flags-controlled-rollout-sdk?teamId=TEAM&flagKey=beta. Inspect the returned treatment boolean. The short feature-flags path has the same contract. An administrator can list without flagKey. POST creates a new rule with expectedVersion zero, PATCH revises and DELETE pauses. Send a JSON body with flagKey, group, offset, rolloutPct, enabled and expectedVersion, and an Idempotency-Key header. The imported assignment handlers are separate internal compatibility APIs. The workspace endpoint accepts only versioned rules.

Test 0%, 100%, collision, pause, stale version, key reuse, missing secret and database tampering. The latency measurement covers local evaluation only. Pause active rollouts before reverting the client. Preserve the signing secret and historical rows. Restore the prior key on a failed rotation. Review signed rule migration before rotating keys.

Both entry points accept schemaVersion 1 and reject unsupported versions. For a single-flag GET that returns HTTP 503, use `fallback.treatment` (always false) for that decision. Honor Retry-After before retrying. Keep the error and its correlation ID for diagnostics. Never replace a signed rule with this transient response. Failed writes and list requests do not return a treatment.

An invalid rule signature on a single-flag read also supplies the control treatment, with HTTP 409 and no automatic retry. Keep the integrity error visible to operators and restore the correct signing key or signed record before retrying. This response never grants a treatment.
