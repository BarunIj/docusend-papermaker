## Scope

Part of #… (<FEATURE_ID>) | Refs #… (NEVER use `Closes #` or `Fixes #` on master trackers `#1`, `#10`, `#11`, or `#15`). Describe the actor, 4-layer implementation (Prisma persistence, domain/crypto, fail-closed v2 API, React UI), dependencies, overlapping PRs, and merge owner.

## Acceptance evidence

| Requirement                        | Observable outcome and side effects | Test path and result         |
| ---------------------------------- | ----------------------------------- | ---------------------------- |
| Replace with one row per criterion | Include success and denial          | Provide the actual test path |

## Reproduction & Negative-Path Proof

Describe an observed failure on the base (or denied security case: 401 anonymous, 403 cross-tenant/spoofed-header/RBAC, 409 conflict), the exact command or input, and the corrected result. Include the regression test path.

## Verification

Tested head `<full SHA>`

List actual commands and results including pass counts (`0` failed, `0` skipped), coverage, `prisma validate`, Prettier, strict `tsc --noEmit`, `verify-pr-evidence.mjs`, denied cases, production build, and desktop/mobile UI evidence. Redact sensitive data.

## Risks and rollout

State simulated and live integrations, remaining gaps, resource measurements, changed dependencies, compatibility, configuration, migrations, and rollback. Explain every inapplicable feature-specific test.

## Required checklist

- [ ] I implemented all 4 production layers (Prisma schema/migration/repo, real crypto/domain, fail-closed `docusend-auth.ts` API, React UI).
- [ ] I mapped all acceptance criteria to observed outcomes and real assertions.
- [ ] I reproduced the failure or new behavior on the base and kept positive + negative regressions.
- [ ] I ran the full verification gate (`verify-pr-evidence.mjs` + test report) with 0 failed and 0 skipped tests.
- [ ] I verified denial (401/403), failure, retry, resource limits, and applicable races and UI flows.
- [ ] I verified compatibility, documentation, deployment steps, and rollback.
- [ ] I inspected the diff for placeholders, weak crypto, spoofable headers, disabled checks, secrets, and test artifacts.

The merge owner must repeat critical scenarios, check the latest protected results, and resolve all review conversations. Follow [the mandatory guide](https://github.com/BarunIj/docusend-papermaker/issues/15) and [docs/engineering/verification.md](docs/engineering/verification.md).
