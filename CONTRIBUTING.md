# Mandatory Feature Implementation, Testing & Verification Guide

This is the merge standard for every DocuSend PaperMaker contributor, reviewer, developer and AI agent. It applies to new features, fixes, refactors, migrations and CI changes. The same requirements apply to repairs on existing branches. A green check is evidence for the cases it ran. The merge owner must also verify the complete user outcome.

## 1. Establish scope before editing

1. Read the entire issue, follow linked specifications, check comments, other claims and open PRs. Check both [the revenue roadmap](https://github.com/BarunIj/docusend-papermaker/issues/1) and [the feature tracker](https://github.com/BarunIj/docusend-papermaker/issues/11) where applicable. Continue existing repairs on their branch. Claim new work in accordance with its tracker.
2. Write one acceptance row per requirement. Identify the actor and permissions, starting state, action, expected output **and side effects**, failure behavior, test and evidence. Resolve ambiguities with the owner. Separate deployment prerequisites and post-release KPIs from the behavior being delivered.
3. Trace the actual path through Next.js middleware, App or Pages Router, session, team and room permissions, API, Prisma relations and migrations, queue, storage, providers and UI. Check call sites, existing types, naming, feature flags, license boundaries, desktop/mobile and custom domains. Compare stored IDs with what the consumer actually resolves.
4. Document dependencies and overlap. Work in isolation, use a feature branch, and test the integrated result on current main. Preserve public contracts, tenant isolation, settings and existing data. Plan a reversible rollout, migration recovery and behavior on old records. Never edit a deployed migration.

## 2. Mandatory for every feature or fix

| Gate                          | Required proof                                                                                                                                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproduction                  | Show the real failure before the repair or an executable acceptance example that fails on the base. Record the failing command, observed result and fixed result. Keep the regression.                                                                                             |
| Unit                          | Exercise the real decision or transformation, valid and invalid inputs, boundaries, defaults, empty and oversized values. Assert exact values, invariants and rejected states.                                                                                                     |
| Integration and contract      | Exercise connected components through the public entry point. Verify actual status, schema, identifiers, headers, stored state, downstream requests and absence of forbidden writes or calls. Test at least one dependency failure.                                                |
| End to end                    | Run the production build. Exercise an actual user or service workflow from entry through persisted outcome or delivered response. Check recovery. Run the browser suite even for backend changes. A helper-only test cannot prove a complete workflow.                             |
| Regression and negative paths | Run all suites. Check missing or invalid input, denied access, stale data, retries, timeouts, partial failure, duplicate actions and safe errors. Retain tests for earlier bugs and verify a plausible broken implementation fails.                                                |
| Security                      | Identify the trust boundary. Try unauthorized and wrong-tenant requests against disposable fixtures. Check validation, redirect and storage targets, secret handling, logging, resource and abuse limits, and dependency advisories. Prove a denial has no protected side effects. |
| Performance and compatibility | Bound requests, bytes and work. Exercise a representative large input. Compare the measured budget with the base. Check supported Node, PostgreSQL, browser and data versions, clean lockfile install, old clients and existing defaults.                                          |
| Completeness                  | Trace every acceptance row to working code. Search the entire diff for placeholders, hardcoded results, dead controls, missing handlers, empty catches, skipped suites, disabled checks and mock-only success paths. Verify deployment configuration and error states.             |
| Evidence                      | Run formatting, lint, types, static and security analysis, coverage, migration, build, API and browser checks. Attach redacted evidence, commands, observations, fixture boundaries and outstanding risks. Test the documented setup and links.                                    |

Use synthetic records. Never run tests against production or upload customer documents. Keep real parsers, ORM, routing, rendering and business rules wherever possible. Simulate only controlled boundaries such as email or paid APIs and assert the outgoing request and resulting state. State precisely what a fixture replaces. A live provider claim requires an authorized sandbox receipt. If a required scenario cannot be verified, document the blocker and keep the PR open.

## 3. Additional gates by feature

- **Authorization, sharing and contracts** — Cover direct and room links, alternate viewers, archived, expired and frozen objects, copied IDs, ancestor denials, roles, revoked membership and consent before and after a slow operation. Test access to the bytes as well as the UI.
- **Database and concurrent work** — Exercise PostgreSQL 16 with actual migrations. Race concurrent requests on one resource. Assert one winner, correct conflict responses, exactly-once side effects, idempotent retries, cleanup and rollback. Test old records, replacement versions, deletion and migration drift.
- **APIs, webhooks and jobs** — Test method, type, fields, pagination, signatures and replay, rate limits, provider failure, deduplication and retry exhaustion. Verify serialized payloads and persistence, including what must never be sent.
- **UI and documents** — Run the happy path, empty/loading/error and retry states at 390 and 1280 pixels. Test keyboard use, focus, labels, clipping, navigation, reload, downloads and stale responses. Use real valid, corrupt, extreme and mixed-format files. Verify destination document, version and physical page.
- **AI and analytics** — Check opt-in and disabled paths, consent, tenant scope, quota denial and timeout, cost bounds, prompt injection, unsupported claims, units and decimals, source grounding, small cohorts, bot traffic and duplicate events. Measure quality KPIs with labeled outcomes before claiming them.
- **Resource-intensive or portable code** — Compare large inputs, timing, query or request count, memory and failure limits against a recorded baseline. Test path, case and line-ending behavior on affected platforms. For changes to support targets, add a corresponding CI runtime.
- **Dependencies and infrastructure** — Check the full lockfile diff, integrity, provenance, license and platform support. Compare advisory reports. Test a valid and deliberately invalid configuration in isolation. Do not expose credentials to fork code. Document provider provisioning, kill switches and rollback.
- **Documentation-only changes** — Validate examples, links, paths, command output and consistency. Explain which feature-specific scenarios are inapplicable. The required automated checks still run.

## 4. Run locally before opening or updating a PR

Use Node 24.22.3, npm 11, Docker, Bash and installed Google Chrome. Keep port 3000 free. Start in the repository root with no production environment files. Use a separate worktree for concurrent changes. Use this disposable database recipe.

```bash
git fetch origin main
npm ci
(
  set -eu
  db=$(docker run --rm -d -p 127.0.0.1:55432:5432 \
    -e POSTGRES_USER=docusend -e POSTGRES_PASSWORD=docusend \
    -e POSTGRES_DB=docusend_test postgres:16)
  trap 'docker stop "$db" >/dev/null' EXIT
  until docker exec "$db" pg_isready -h 127.0.0.1 -U docusend -d docusend_test >/dev/null; do sleep 1; done
  export POSTGRES_PRISMA_URL=postgresql://docusend:docusend@127.0.0.1:55432/docusend_test
  export POSTGRES_PRISMA_URL_NON_POOLING="$POSTGRES_PRISMA_URL"
  export POSTGRES_PRISMA_SHADOW_URL=postgresql://docusend:docusend@127.0.0.1:55432/shadow_test
  npm run verify:ci -- origin/main
)
git diff --check origin/main
git status --short
```

Set `CHROME_BIN` to the local Chromium executable when needed. Both Prisma URLs must identify the same disposable loopback database ending in `_test` without query parameters. The complete command discovers tracked and new tests. Stage new files before the final run. Check that no secrets, credentials, test data, build output or dependency directories are staged.

Use focused commands to diagnose a failure inside that environment after setup. Finish with the full command.

```bash
npm exec -- prisma validate
npm exec -- prisma migrate deploy
node --import tsx --test --test-concurrency=1 lib/roast/review.verify.ts
node --import tsx --test --test-concurrency=1 .github/scripts/*.test.mjs
npm exec -- prettier --ignore-path /dev/null --check .github/scripts/verify.mjs
npm run lint
npm exec -- tsc --noEmit
NEXT_TELEMETRY_DISABLED=1 npm run build
CHROME_BIN=/usr/bin/chromium node --import tsx --test .github/scripts/public.browser.test.cjs
npm audit --package-lock-only --ignore-scripts --json
```

Use Node's test runner. Name suites `.test`, `.spec` or `.verify` before the JS or TS extension. Put production-browser tests in `.browser.test.cjs`. Avoid global state across cases. Never suppress errors, lower thresholds, skip cases, delete existing coverage or substitute a tautology. The audit can return a nonzero exit for inherited advisories. Record the comparison and triage existing risk. A missing report is a failure.

## 5. Evidence and merge decision

Use the [mandatory PR template](https://github.com/BarunIj/docusend-papermaker/blob/main/.github/pull_request_template.md). Include issue references, acceptance rows, a red-to-green reproduction, concrete tests, exact results, scope, overlaps, resource evidence, compatibility, rollback and unresolved limitations. Label untested behavior. Do not check a box for a command that failed or was never run.

A reviewer must inspect the implementation and assertions, repeat critical paths on the final tree, review each valid exception and confirm every acceptance row. If integration changes the tree, repeat verification. Require the current protected checks, no unresolved review threads and a current base. Verify the merge on main, link its evidence and close only the completed standalone issue or tracker item. Keep multi-feature trackers open until all items are verified.

Read the [quality controls and defect analysis](https://github.com/BarunIj/docusend-papermaker/blob/main/docs/verification.md) for exact enforcement and limits. Keep this guide, AGENTS.md, the PR template, the pinned guide issue and CI in sync whenever the rules change.
