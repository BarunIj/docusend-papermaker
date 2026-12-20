# DocuSend Engineering Verification Standard

This document defines the mandatory 4-layer production standard and verification gate for every feature, fix, and pull request in `docusend-papermaker`. It complements `CONTRIBUTING.md`, `docs/verification.md`, and standing Issue #15.

## 1. Mandatory 4-Layer Production Architecture

Every feature pull request MUST implement all four vertical layers end-to-end. Partial scaffolds, volatile in-memory-only repositories, placeholder hashes, or spoofable request headers are rejected automatically by CI.

1. **Layer 1 — Persistent Storage (Prisma + PostgreSQL)**
   - Define real Prisma models in `prisma/schema/<domain>.prisma` with explicit foreign keys, tenant scoping (`teamId`), and Postgres-safe index names (`<= 55` characters).
   - Generate exact SQL migrations via `prisma migrate diff` using `IF NOT EXISTS` and clean EOF (no trailing blank lines).
   - Implement a Prisma-backed repository (`lib/<domain>/prisma-repository.ts`) using `@/lib/prisma` (lazy-loaded in default production wiring so unit tests can inject deterministic test doubles without requiring live DB credentials).
2. **Layer 2 — Real Domain Logic & Cryptographic Security**
   - Use Node `crypto` / WebCrypto (`HMAC-SHA256`, `AES-256-GCM`, `crypto.timingSafeEqual`, `crypto.randomBytes`) for all webhook signatures, tokens, cookies, and secret encryption. Never use FNV-1a, MD5, or SHA-1 for security controls.
   - Enforce per-tenant isolation on every read/write key, optimistic concurrency control (`expectedVersion` -> `409 Conflict`) where concurrent mutations occur, and immutable ledger/audit records.
3. **Layer 3 — Fail-Closed Authenticated API (`app/api/v2/...`)**
   - Authenticate every protected route through `lib/api/v2/docusend-auth.ts` (`requireTeamAuth`).
   - Accept only verified NextAuth sessions (`getServerSession(authOptions)`) or SHA-256 hashed `RestrictedToken` credentials backed by active, unblocked `UserTeam` membership and RBAC role checks.
   - Explicitly reject spoofable raw headers (`x-tenant-id`, `x-actor-roles`, `x-actor-permissions`, `x-actor-id`) with `403 Forbidden`.
   - Next.js App Router `route.ts` files MUST export only `dynamic` and HTTP verb handlers (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`).
4. **Layer 4 — Production UI + Positive/Negative Regression Tests**
   - Ship accessible React `.tsx` UI components (`components/...`) wired to the API endpoints with loading, error, empty, and success states.
   - Ship deterministic Node 24 tests covering both happy paths and negative security/failure paths (401 anonymous, 403 cross-tenant/spoofed-header/insufficient-role, 400 validation, 409 conflict/replay, provider failures).

## 2. Automated Verification Gate

Run all local checks before opening or updating a PR:

```bash
npx prisma validate
npx prettier --check <changed-files>
npx tsc --noEmit
node .github/scripts/guard.mjs
node --test --test-reporter=json <test-files> > /tmp/test-report.json
node scripts/ci/verify-pr-evidence.mjs --test-report /tmp/test-report.json
```

## 3. Master Tracker Reference Policy

Tracking issues (`#1`, `#10`, `#11`, `#15`) stay open until every item is independently verified. Never write `Closes #1`, `Fixes #1`, `Closes #10`, `Fixes #10`, `Closes #11`, `Fixes #11`, `Closes #15`, or `Fixes #15` in commit messages or PR bodies. Always use `Part of #<tracker> (<FEATURE_IDs>)` and `Refs #<tracker>`.
