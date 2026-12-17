## Scope

Refs #… (include the tracker feature number or standalone issue). Describe the actor, implementation, dependencies, overlapping PRs and merge owner.

## Acceptance evidence

| Requirement                        | Observable outcome and side effects | Test path and result         |
| ---------------------------------- | ----------------------------------- | ---------------------------- |
| Replace with one row per criterion | Include success and denial          | Provide the actual test path |

## Reproduction

Describe an observed failure on the base, the exact command or input, and the corrected result. Include the regression path.

## Verification

Tested head `<full SHA>`

List actual commands and results including pass counts, coverage, denied cases, production build, security and dependency comparisons, and desktop/mobile evidence. Redact sensitive data.

## Risks and rollout

State simulated and live integrations, remaining gaps, resource measurements, changed dependencies, compatibility, configuration, migrations and rollback. Explain every inapplicable feature-specific test.

## Required checklist

- [ ] I mapped all acceptance criteria to observed outcomes and real assertions.
- [ ] I reproduced the failure or new behavior on the base and kept the regression.
- [ ] I ran the full verification command and reviewed every failure, warning and test count.
- [ ] I tested denial, failure, retry, resource limits and applicable races and UI flows.
- [ ] I verified compatibility, documentation, deployment steps and rollback.
- [ ] I inspected the diff for placeholders, disabled checks, secrets and test artifacts.

The merge owner must repeat critical scenarios, check the latest protected results and resolve all review conversations. Follow [the mandatory guide](https://github.com/BarunIj/docusend-papermaker/issues/15).
