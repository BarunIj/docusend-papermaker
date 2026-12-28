# Foundation verification standard

Read the [mandatory contributor guide](../../CONTRIBUTING.md), [controls](controls.md), [incident review](incidents.md) and [repository verification instructions](../verification.md). Use the same acceptance criteria on a repair branch and on a new feature. The pinned [issue #15](https://github.com/BarunIj/docusend-papermaker/issues/15) mirrors CONTRIBUTING.md. The rollout in [#20](https://github.com/BarunIj/docusend-papermaker/issues/20) is a tracker. Leave its feature boxes open until each feature is independently verified and merged.

## Four layers for a new feature

1. Define the Prisma models, tenant ownership, deletion behavior, constraints and indexes. Generate SQL with Prisma, review it and replay migrations twice on empty PostgreSQL 16. Keep applied migrations immutable. Verify rollback with a backup and preserve existing data.
2. Implement real domain operations and use platform cryptographic libraries. Test retries, replay, concurrency, storage failure and restoration. Put authoritative cross-request state in durable storage. The local rate and circuit helpers alone cannot enforce a shared quota.
3. Use the shared team guard for protected v2 HTTP methods. Check the permission required by the operation. Public viewer and provider endpoints need their own scoped proof. Check authorization again at the point that delivers bytes. Keep handler internals out of Next.js route exports.
4. Wire accessible UI to existing data and real routes. Check empty, loading, failure, retry, revocation and success at both supported widths. Exercise the actual destination after a mutation and compare stored records. Include negative tests for each trust boundary.

Explain excluded layers for fixes, infrastructure and documentation. Automated checks support the acceptance review. They do not prove feature completeness.

## Reproduce the checks

Use the disposable environment in CONTRIBUTING.md. In its subshell, after exporting the database URLs, run the following commands from a clean candidate checkout.

```bash
export RUNNER_TEMP="$(mktemp -d)"
git diff --check origin/main
git diff --no-renames origin/main HEAD > "$RUNNER_TEMP/changes.diff"
node scripts/ci/verify-pr-evidence.mjs --diff "$RUNNER_TEMP/changes.diff"
npm run verify:ci -- origin/main
node scripts/ci/verify-pr-evidence.mjs --test-report "$RUNNER_TEMP/regression-evidence.json"
node scripts/ci/verify-pr-evidence.mjs --test-report "$RUNNER_TEMP/browser-evidence.json"
```

Save the completed PR body to a local file outside the worktree. Run `node scripts/ci/verify-pr-evidence.mjs --pr-body /tmp/pr-body.md`. GitHub also checks the exact SHA and the base template. Never set a review flag to simulate approval. On owner-authored branches, the personal owner publishes the current SHA in the PR evidence for a fresh check and manually reviews the diff before merge. For other authors, refresh the evidence after approval by an independent maintainer.

## Batch 1 rollout

- Deploy migrations before the server. Back up the database, check for orphaned foundation records before adding foreign keys, and stop on drift. To roll back, revert the application first and retain the new tables until data recovery is verified.
- Open `/docusend` as a workspace member. The console shows recent owned documents with a nonempty primary version and known size at most 50 MiB. Use the existing upload flow before creating another tracked link. The v2 API requires a stored document ID and matching byte count. A retry uses the original idempotency key.
- Workspace plans and overrides govern destination capacity, including the first link. The v2 meter separately budgets first-link operations and AI credits. Never copy stored object counts into operation counters. Existing counters survive subscription changes. They are cumulative, with no implicit monthly reset. The database triggers enforce physical capacity inside the same transaction as creation. If either limit denies the insert, the entire operation rolls back.
- With managed Razorpay checkout configured, route subscription events and refunds only to `/api/webhooks/razorpay`. The legacy v2 Razorpay receiver rejects requests with 409 in this mode. Verified plan changes and the metering tier commit in one transaction. Agency maps to business workspace capacity and AGENCY metering. A refund or expiry revokes both without resetting usage. Keep independent provider credentials separate. Before enabling, reconcile existing provider rows and invoke subscription sync for each active account. Check external subscription ownership and resolve conflicts before switching providers. A duplicate notification is safe. Disable new checkout first during rollback and keep handling subscription events until outstanding charges are reconciled.
- Configure independent secrets for CRM encryption, DNS proofs, deal sessions, trusted deal callbacks, paywall cookies and payment webhooks. Use `CRM_SYNC_ENCRYPTION_KEY`, `AGENCY_PORTAL_VERIFICATION_SECRET`, `DEAL_ROOM_SIGNING_SECRET`, `DEAL_ROOM_CALLBACK_SECRET`, `PAYWALL_TOKEN_SECRET` and provider-specific webhook keys. Keep them server-side. Use a trusted callback adapter only after it validates the provider event against the room, buyer and quoted amount. Without the adapter, later deal stages remain unavailable.
- The payment console supports one-time Stripe Connect checkout and Gumroad license verification for active PDF document links. Recurring and Lemon Squeezy paywall activation remain unavailable pending complete provider lifecycles. Billing webhook parsing is separate from viewer unlock. DNS, external CRM delivery, payment settlement, booking and signing require independent sandbox checks before live rollout. Never treat fixtures as proof of delivery.
