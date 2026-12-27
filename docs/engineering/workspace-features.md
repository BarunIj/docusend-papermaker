# Shipping a workspace tool

Start with the latest reviewed foundation (#21) and keep only one feature in the comparison. Keep the existing branch history. Do not reapply the original shared import as a fresh patch. A feature targeting the foundation is a dependency for review. Wait for #21 to land, compare against the resulting main tree, retarget and rerun the full suite before merging.

## Add a tool

1. Place a static `tool.json` containing a title and description beside the new page under `app/(ee)/docusend/<slug>/`. The hub discovers these at build time. Use lower-case letters, digits and hyphens. Check the actual destination in Chromium.
2. Use `WorkspacePage` with the correct allowed roles. It verifies session membership and blocks a requested workspace when it is unavailable. Keep workspace-specific components below the keyed boundary. The activity page shows the latest 25 acknowledgements belonging to the signed-in actor.
3. Put bounded domain validation and state transitions behind `workspaceEndpoint`. It accepts at most 32 KiB of JSON, enforces the shared v2 guard and serializes each team's feature mutations on a PostgreSQL row. It limits each tenant and tool to 120 authenticated calls per minute across workers. Check resource ownership, current version and extra grants inside the transaction. Never send external requests from the transaction. Use a durable outbox for delivery.
4. A mutation must carry an Idempotency-Key between 8 and 128 characters. Preserve the exact JSON field order on transport retry. The receipt binds team, operation family, actor, method and body. Only return a non-sensitive target identifier and positive revision. Re-read data through today's access rules. Never return a stored bearer secret, document bytes or permission grant from a receipt. `useTool` preserves a pending key during connection failures and discards obsolete responses.
5. Use additive migrations. Deploy the tables before serving the new pages. Retain receipts for the full retry lifetime. They are removed on workspace deletion. Back up and review retention before any cleanup. Roll back the application first. Never reset a shared database or edit an applied migration.

## Review evidence

Run the [verification recipe](verification.md). Use `tests/workspace/operations.test.cjs` for concurrent duplicate submissions, changed payloads, user-scope denial, rollback and rate limiting. Add feature-specific tests through the actual route exports and PostgreSQL. Use `tests/workspace/activity.browser.test.cjs` for the production browser harness at both widths. Exercise the real action, inspect the database, reload, switch teams, revoke access and check a failed request with recovery. Keep the assertions from the old suite. A passing focused command alone is insufficient.

For each PR record the tested SHA, exact workflow, commands, result counts, untested providers, activation and rollback. Treat tests in a separate worktree as evidence for that tree only. Do not check off acceptance until the reviewed base and the final head pass the required workflows together.
