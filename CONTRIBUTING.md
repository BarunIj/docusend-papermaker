# Before opening a pull request

Start at [the shared tracker](https://github.com/BarunIj/docusend-papermaker/issues/1). Read the latest claims and open PRs. Continue an existing repair on its branch. For new work, claim one feature and include its number and `Refs #1` in your PR.

## Run the same checks as GitHub

Use a clean checkout, Node 24, npm 11, PostgreSQL 16 and Chrome. Keep production credentials and real documents out of the test environment. Run these commands in Bash from the repository root. The Docker example uses a temporary database and deletes it on exit.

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
```

With a running test server, export the three variables and run the last command. The first two must point to the same loopback database ending in `_test` with no query parameters. Leave port 3000 free. The browser tests use installed Google Chrome by default. Set `CHROME_BIN` to an executable path to use local Chromium.

## What fails the check

- A PR that changes JavaScript, TypeScript, SQL or Prisma files must add or update a test. Deleting a suite alone does not count. The reviewer checks that the test reproduces the bug or exercises the new behavior.
- Use Node's test runner with `.test`, `.spec` or `.verify` before the JS or TS extension. The runner discovers these files across the checkout, including scripts with standalone assertions. Use `.browser.test.cjs` for tests that need the production build. Each suite runs in an isolated process. A nonzero exit fails CI.
- The check covers whitespace, formatting, schema validation, two migration deployments, migration status, database drift, regression tests, lint, types, production build and browser tests. Formatting checks include the project's standard files plus new and previously formatted source files. Existing style debt is reported separately.
- The document test uses real PostgreSQL records and request handlers. Authentication and external services use fixtures. Browser tests check signed-out redirects at 390 and 1280 pixels. Builds containing the public reviewer also check workspace recovery, one upload, copied URL and analytics.
- GitHub uploads available JUnit XML files as `test-results` for seven days, including on test failure. Earlier failures can prevent later reports. Read the first failed command in the log.

## Review and merge

Fill in the PR template. Include the failing example, local results, overlapping PRs, and any untested provider or staging behavior. Test overlapping branches together in a temporary checkout before merging. Use test data and redact evidence. Leave feature completeness, provider delivery, accessibility and business-rule review with the named reviewer.

The merge owner checks the latest commit against current `main`. Inspect fork changes before approving their workflows. After an integration change, update dependent branches and repeat the checks. Record the final SHA and next owner on the tracker or PR.

### Repository administrator

The workflow reports `checks`. GitHub enforces merges separately. In **Settings → Rules → Rulesets**, import [the main branch ruleset](.github/rulesets/main.json) once if the equivalent rule is absent. Verify it is **Active** and applies to `main`. It requires the GitHub Actions check `checks` on an up-to-date branch. Keep the job name and rule in sync. Test the rule on a failing PR before relying on it.
