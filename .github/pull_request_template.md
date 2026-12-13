## Scope and ownership

- Refs #1, feature number and claim link
- Author responsible for fixes
- Reviewer or merge owner
- What changed, what is still missing, and which open PRs overlap

## Evidence for the latest commit

- [ ] I reproduced the issue or described the new behavior and added a regression test. Include the test path and what failed before the fix.
- [ ] I ran `npm ci` and `npm run verify:ci -- origin/main` with a disposable database. Include commands, results and any skipped checks.
- [ ] I checked success, denied access, invalid input, retries and failure side effects. Include the relevant cases from #1.
- [ ] I verified desktop and mobile behavior, loading, empty and error states for UI changes. Attach redacted evidence or explain why this is inapplicable.
- [ ] I tested overlapping changes together and checked migrations, configuration, external services and rollback. Identify simulated services and any remaining staging checks.

## Before merge

- [ ] The reviewer confirmed the tests cover the actual behavior and inspected changes to workflows, permissions and dependencies.
- [ ] The merge owner confirmed the latest `checks` run passed against current `main`, conflicts were resolved and follow-up work has an owner. Keep the shared tracker open.
