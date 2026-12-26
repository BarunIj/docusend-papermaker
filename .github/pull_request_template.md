## Scope

Part of #… (<FEATURE_ID>) | Refs #… (NEVER use `Closes #` or `Fixes #` on master trackers `#1`, `#10`, `#11`, `#15`, or `#20`). Describe the actor, 4-layer implementation (Prisma persistence, domain/crypto, fail-closed v2 API, React UI), dependencies, overlapping PRs, and merge owner.

## Acceptance evidence

| Requirement                        | Observable outcome and side effects | Test path and result         |
| ---------------------------------- | ----------------------------------- | ---------------------------- |
| Replace with one row per criterion | Include success and denial          | Provide the actual test path |

## Reproduction

Describe an observed failure on the base (or denied security case: 401 anonymous, 403 cross-tenant/spoofed-header/RBAC, 409 conflict), the exact command or input, and the corrected result. Include the regression test path.

## Verification

Tested head `<full SHA>`

List actual commands and results including pass counts (`0` failed, `0` skipped), coverage, `prisma validate`, Prettier, strict `tsc --noEmit`, `verify-pr-evidence.mjs`, denied cases, production build, and desktop/mobile UI evidence. Redact sensitive data.

## Risks and rollout

State simulated and live integrations, remaining gaps, resource measurements, changed dependencies, compatibility, configuration, migrations, and rollback. Explain every inapplicable feature-specific test.

## Required checklist

- [ ] I mapped all acceptance criteria to observed outcomes and real assertions.
- [ ] I reproduced the failure or new behavior on the base and kept the regression.
- [ ] I ran the full verification command and reviewed every failure, warning and test count.
- [ ] I tested denial, failure, retry, resource limits and applicable races and UI flows.
- [ ] I verified compatibility, documentation, deployment steps and rollback.
- [ ] I inspected the diff for placeholders, disabled checks, secrets and test artifacts.

- [ ] I verified the applicable persistence, domain, API and UI layers and documented any exclusions.
- [ ] I checked the actual test reports for failures, skipped cases and missing suites.

The merge owner must repeat critical scenarios, check the latest protected results, and resolve all review conversations. Follow [the mandatory guide](https://github.com/BarunIj/docusend-papermaker/issues/15) and [docs/engineering/verification.md](docs/engineering/verification.md).
