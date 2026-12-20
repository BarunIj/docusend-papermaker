import assert from "node:assert/strict";
import test from "node:test";

import {
  validateDiff,
  validatePrBody,
  validateTestReport,
} from "./verify-pr-evidence.mjs";

const VALID_PR_BODY = `
## Scope
Part of #1 (ISSUE1-F01) | Refs #1. Implements 4-layer production Pay-to-View links.

## Acceptance evidence
| Requirement | Observable outcome | Test path |
| --- | --- | --- |
| Paywall gate | Verified 200 unlocked / 401 anonymous / 403 cross-tenant | lib/paywall/__tests__/paywall.test.ts |

## Reproduction & Negative-Path Proof
Verified 401 unauthorized for anonymous viewer and 403 forbidden for cross-tenant spoofed header.

## Verification
Tested head 3f03524. 12 passed, 0 failed, 0 skipped.

## Risks and rollout
Prisma migration uses IF NOT EXISTS. Rollback drops isolated paywall tables.

## Required checklist
- [x] All 4 production layers implemented.
- [x] Positive and negative tests passed with 0 skipped.
`;

test("validatePrBody accepts a complete PR body with checked items and negative proof", () => {
  const errors = validatePrBody(VALID_PR_BODY);
  assert.deepEqual(errors, []);
});

test("validatePrBody rejects Closes/Fixes on master tracker issues #1, #10, #11, #15", () => {
  for (const tracker of [1, 10, 11, 15]) {
    const body = VALID_PR_BODY.replace("Refs #1", `Closes #${tracker}`);
    const errors = validatePrBody(body);
    assert.ok(
      errors.some((e: string) => e.includes(`master tracker #${tracker}`)),
      `Expected master tracker rejection for #${tracker}`,
    );
  }
});

test("validatePrBody rejects unchecked boxes, missing sections, and missing negative proof", () => {
  const badBody =
    "## Scope\nRefs #1\n## Required checklist\n- [ ] Incomplete\n";
  const errors = validatePrBody(badBody);
  assert.ok(
    errors.some((e: string) => e.includes("Missing required PR section")),
  );
  assert.ok(errors.some((e: string) => e.includes("unchecked checklist")));
  assert.ok(errors.some((e: string) => e.includes("negative-path")));
});

test("validateDiff rejects spoofable raw headers in app/api routes", () => {
  const diff = [
    "+++ b/app/api/v2/demo/route.ts",
    '+const tenant = req.headers.get("x-tenant-id");',
  ].join("\n");
  const errors = validateDiff(diff);
  assert.ok(
    errors.some((e: string) =>
      e.includes('Spoofable raw auth header "x-tenant-id"'),
    ),
  );
});

test("validateDiff rejects placeholder FNV-1a and MD5 crypto in production files", () => {
  const diff = [
    "+++ b/lib/security/sig.ts",
    '+const h = crypto.createHash("md5").update(data).digest("hex");',
    "+let hash = 2166136261;",
  ].join("\n");
  const errors = validateDiff(diff);
  assert.equal(errors.length, 2);
});

test("validateDiff rejects skipped tests and continue-on-error in workflows", () => {
  const skippedCall = ["it", "skip"].join(".") + '("flaky", () => {});';
  const diff = [
    "+++ b/lib/demo/demo.test.ts",
    `+${skippedCall}`,
    "+++ b/.github/workflows/ci.yml",
    "+continue-on-error: true",
  ].join("\n");
  const errors = validateDiff(diff);
  assert.equal(errors.length, 2);
});

test("validateTestReport passes on non-empty 100% green report and fails closed on empty/failing/skipped", () => {
  assert.deepEqual(
    validateTestReport({ total: 10, passed: 10, failed: 0, skipped: 0 }),
    [],
  );
  assert.ok(
    validateTestReport({ total: 0, passed: 0, failed: 0, skipped: 0 }).length >
      0,
  );
  assert.ok(
    validateTestReport({ total: 5, passed: 4, failed: 1, skipped: 0 }).length >
      0,
  );
  assert.ok(
    validateTestReport({ total: 5, passed: 4, failed: 0, skipped: 1 }).length >
      0,
  );
});
