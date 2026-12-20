# Mandatory 4-Layer Production Feature & Verification Guide

This standing guide mirrors `AGENTS.md`, `CONTRIBUTING.md`, and `docs/engineering/verification.md`. Keep this issue open permanently.

## Mandatory 4-Layer Production Bar

1. **Persistence:** Real Prisma models + exact `prisma migrate diff` SQL migration + Prisma-backed repository.
2. **Domain & Cryptography:** Real Node `crypto` / WebCrypto (`HMAC-SHA256`, `AES-256-GCM`, `timingSafeEqual`), tenant isolation, optimistic locking (`409`).
3. **Fail-Closed API:** Next.js App Router v2 routes authenticated via `lib/api/v2/docusend-auth.ts` (rejecting spoofable `x-tenant-id`/`x-actor-roles`/`x-actor-permissions` headers).
4. **UI & Regression Suite:** Accessible React `.tsx` components + positive & negative Node 24 tests verified with `scripts/ci/verify-pr-evidence.mjs --test-report`.

## Master Tracker Protection

Never use `Closes #` or `Fixes #` for `#1`, `#10`, `#11`, or `#15`. Always use `Part of #<tracker> (<FEATURE_IDs>)` and `Refs #<tracker>`.
