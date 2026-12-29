import { execFileSync } from "node:child_process";

// Count registered cases as well as skip events. Conditional registration can
// silently remove cases without a skip event, even with a successful process.
export const requiredCases = {
  "lib/usage-metering/__tests__/prisma-repository.test.ts": 2,
  "lib/usage-metering/__tests__/billing-payload.test.ts": 4,
  "lib/paywall/__tests__/prisma-repository.test.ts": 1,
  "lib/deal-room/__tests__/prisma-repository.test.ts": 1,
  "lib/crm-sync/__tests__/prisma-repository.test.ts": 1,
  "lib/api/v2/__tests__/foundation-routes.test.ts": 7,
  "lib/agency-portal/__tests__/prisma-repository.test.ts": 2,
  ".github/scripts/foundation-postgres.test.cjs": 8,
  ".github/scripts/required-jobs.test.mjs": 2,
  ".github/scripts/owner-policy.test.mjs": 14,
  "lib/agency-portal/__tests__/agency-portal.test.ts": 9,
  "lib/api/v2/__tests__/docusend-auth.test.ts": 10,
  "lib/api/v2/__tests__/docusend-env.test.ts": 5,
  "lib/crm-sync/__tests__/crm-sync.test.ts": 11,
  "lib/deal-room/__tests__/deal-room.test.ts": 5,
  "lib/paywall/__tests__/paywall.test.ts": 7,
  "lib/usage-metering/__tests__/usage-metering.test.ts": 14,
  "scripts/ci/verify-pr-evidence.test.ts": 9,
  ".github/scripts/bidder-postgres.test.cjs": 1,
  ".github/scripts/buyer-engagement.test.cjs": 1,
  ".github/scripts/buyer-reading-route.test.cjs": 1,
  ".github/scripts/clickhouse.test.mjs": 1,
  ".github/scripts/diligence.test.cjs": 1,
  ".github/scripts/nda-pages.test.cjs": 1,
  ".github/scripts/nda-session.test.cjs": 1,
  ".github/scripts/policy.test.mjs": 3,
  ".github/scripts/portable.test.mjs": 2,
  ".github/scripts/public.browser.test.cjs": 8,
  ".github/scripts/quality.test.mjs": 6,
  ".github/scripts/readiness-postgres.test.cjs": 1,
  ".github/scripts/readiness.test.cjs": 1,
  ".github/scripts/sharing.test.cjs": 1,
  "ee/features/ai/lib/briefing/briefing.verify.ts": 11,
  "ee/features/request-lists/lib/client-upload-link.test.ts": 2,
  "lib/api/links/protected-archives.verify.ts": 1,
  "lib/api/links/protected-downloads.verify.ts": 4,
  "lib/api/views/consume-viewer-otp.test.ts": 2,
  "lib/api/views/otp-postgres.test.ts": 1,
  "lib/buyer-engagement/budget.test.ts": 1,
  "lib/buyer-engagement/r38.test.ts": 1,
  "lib/buyer-engagement/scoring.test.ts": 5,
  "lib/dataroom/readiness/r38.test.ts": 1,
  "lib/dataroom/readiness/readiness.test.ts": 5,
  "lib/diligence-qa/diligence.test.ts": 6,
  "lib/intent/intent-api.verify.ts": 4,
  "lib/intent/intent-delivery.verify.ts": 1,
  "lib/intent/intent-scoring.verify.ts": 1,
  "lib/roast/review.verify.ts": 6,
  "lib/signing/clickwrap.test.ts": 4,
  "lib/signing/nda-access.verify.ts": 1,
  "lib/utils/forensic-watermark.test.ts": 3,
  "lib/video-analytics/playback.verify.ts": 1,
  "lib/video/processing-plan.verify.ts": 1,
};

export function checkInventory(paths) {
  const seen = new Set(paths);
  for (const path of Object.keys(requiredCases))
    if (!seen.has(path)) throw Error("Missing mandatory suite " + path);
}

// Per-module floors prevent an unrelated well-covered helper masking a
// critical module that is no longer exercised. Order is lines, branches, functions.
export const critical = {
  "app/api/v2/billing/webhooks/[provider]/handlers.ts": [80, 65, 75],
  "app/api/v2/billing/webhooks/[provider]/route.ts": [80, 65, 75],
  "app/api/v2/deal-rooms/[slug]/advance/handlers.ts": [80, 65, 75],
  "app/api/v2/deal-rooms/[slug]/advance/route.ts": [80, 65, 75],
  "app/api/v2/paywall/checkout/handlers.ts": [80, 65, 75],
  "app/api/v2/paywall/checkout/route.ts": [80, 65, 75],
  "app/api/v2/paywall/links/[linkId]/handlers.ts": [80, 65, 75],
  "app/api/v2/paywall/links/[linkId]/route.ts": [80, 65, 75],
  "app/api/v2/paywall/webhooks/[provider]/handlers.ts": [80, 65, 75],
  "app/api/v2/paywall/webhooks/[provider]/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/agency-portal/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/agency-portal/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/agency-portal/workspaces/handlers.ts": [
    80, 65, 75,
  ],
  "app/api/v2/teams/[teamId]/agency-portal/workspaces/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/billing/usage/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/billing/usage/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/crm-sync/connections/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/crm-sync/connections/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/crm-sync/webhooks/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/crm-sync/webhooks/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/deal-rooms/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/deal-rooms/route.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/onboarding/first-link/handlers.ts": [80, 65, 75],
  "app/api/v2/teams/[teamId]/onboarding/first-link/route.ts": [80, 65, 75],
  "lib/agency-portal/crypto.ts": [80, 65, 75],
  "lib/agency-portal/domain-verifier.ts": [80, 65, 75],
  "lib/agency-portal/prisma-repository.ts": [80, 65, 75],
  "lib/agency-portal/service.ts": [80, 65, 75],
  "lib/agency-portal/types.ts": [80, 65, 75],
  "lib/api/v2/docusend-auth.ts": [80, 65, 75],
  "lib/api/v2/docusend-env.ts": [80, 65, 75],
  "lib/crm-sync/crypto.ts": [80, 65, 75],
  "lib/crm-sync/prisma-repository.ts": [80, 65, 75],
  "lib/crm-sync/service.ts": [80, 65, 75],
  "lib/crm-sync/types.ts": [80, 65, 75],
  "lib/deal-room/crypto.ts": [80, 65, 75],
  "lib/deal-room/prisma-repository.ts": [80, 65, 75],
  "lib/deal-room/service.ts": [80, 65, 75],
  "lib/deal-room/types.ts": [80, 65, 75],
  "lib/paywall/paywall-crypto.ts": [80, 65, 75],
  "lib/paywall/paywall-repository.ts": [80, 65, 75],
  "lib/paywall/paywall-service.ts": [80, 65, 75],
  "lib/usage-metering/billing-webhooks.ts": [80, 65, 75],
  "lib/usage-metering/crypto.ts": [80, 65, 75],
  "lib/usage-metering/plan-limits.ts": [80, 65, 75],
  "lib/usage-metering/prisma-repository.ts": [80, 65, 75],
  "lib/usage-metering/service.ts": [80, 65, 75],
  "lib/usage-metering/types.ts": [80, 65, 75],
  "lib/api/views/consume-viewer-otp.ts": [100, 90, 100],
  "lib/utils/forensic-watermark.ts": [100, 90, 100],
  "lib/signing/clickwrap-integrity.ts": [95, 80, 95],
  "lib/signing/clickwrap-access.ts": [95, 65, 85],
  "lib/intent/intent-scoring.ts": [95, 85, 95],
  "lib/intent/verify-view.ts": [90, 80, 95],
  "lib/intent/visit-counts.ts": [90, 75, 95],
  "lib/intent/send-hot-lead-alert.ts": [85, 70, 90],
  "lib/roast/review.ts": [90, 90, 90],
  "lib/roast/share.ts": [95, 85, 95],
  "pages/api/roast.ts": [95, 80, 95],
  "lib/diligence-qa/access.ts": [95, 65, 80],
  "lib/diligence-qa/draft.ts": [90, 70, 80],
  "lib/diligence-qa/retrieve.ts": [90, 75, 85],
  "ee/features/ai/lib/briefing/generate.ts": [95, 85, 95],
  "ee/features/ai/lib/briefing/access.ts": [90, 60, 70],
  "ee/features/ai/lib/briefing/evidence.ts": [90, 75, 90],
  "lib/dataroom/readiness/scoring.ts": [95, 90, 90],
  "lib/dataroom/readiness/room.ts": [95, 75, 95],
  "lib/dataroom/readiness/r38.ts": [95, 90, 95],
  "lib/buyer-engagement/record-reading.ts": [95, 85, 95],
  "lib/buyer-engagement/scoring.ts": [95, 85, 85],
  "lib/buyer-engagement/room.ts": [95, 65, 95],
  "lib/buyer-engagement/r38.ts": [95, 90, 95],
  "lib/local-r38.ts": [95, 80, 95],
  "lib/video/processing-plan.ts": [100, 100, 100],
};

export function coverageTargets(base, changes) {
  const targets = { ...critical };
  if (base) {
    const existing = new Set(
      execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", base], {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      }).split("\0"),
    );
    for (const path of changes) {
      if (
        !existing.has(path) &&
        /^(?:lib\/|ee\/.*\/lib\/|pages\/api\/|app\/(?:.*\/)?api\/).*\.[cm]?[jt]s$/.test(
          path,
        ) &&
        !/\.(?:test|verify|spec|d)\.[cm]?[jt]s$/.test(path)
      ) {
        targets[path] ??= [80, 65, 75];
      }
    }
  }
  return targets;
}

export function checkRun(report, paths, targets = {}) {
  if (!paths.length || report.cases.length)
    throw Error("Empty, skipped or pending cases: " + report.cases.join(", "));
  for (const file of paths) {
    const row = report.files[file];
    if (
      !row ||
      !row.tests ||
      row.tests < (requiredCases[file] ?? 1) ||
      row.tests !== row.passed ||
      row.failed ||
      row.skipped ||
      row.todo ||
      row.cancelled
    )
      throw Error("Missing or incomplete test results for " + file);
  }
  for (const [path, min] of Object.entries(targets)) {
    const actual = report.coverage[path];
    if (
      !actual ||
      min.some((floor, i) => !Number.isFinite(actual[i]) || actual[i] < floor)
    ) {
      throw Error(
        "Insufficient coverage for " +
          path +
          " (line/branch/function). Expected " +
          min +
          "; received " +
          (actual ?? "no execution"),
      );
    }
  }
}

// Validate externally supplied reports as well as the native per-suite Node evidence.
export function validateTestReport(rawReport) {
  const errors = [];
  let parsed;
  try {
    parsed = typeof rawReport === "string" ? JSON.parse(rawReport) : rawReport;
  } catch (err) {
    return [`Invalid JSON test report: ${err.message}`];
  }

  if (!parsed || typeof parsed !== "object") {
    return ["Test report must be a JSON object."];
  }

  const native = "files" in parsed;
  if (
    native &&
    (!Array.isArray(parsed.cases) ||
      parsed.cases.length ||
      !parsed.files ||
      typeof parsed.files !== "object" ||
      Array.isArray(parsed.files) ||
      !Object.keys(parsed.files).length)
  ) {
    return ["Missing suites or incomplete cases in test evidence."];
  }
  for (const [name, row] of Object.entries(
    native ? parsed.files : { "test report": parsed },
  )) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push("Invalid counts for " + name);
      continue;
    }
    const total = native ? row.tests : (row.total ?? row.tests);
    const passed = native ? row.passed : (row.passed ?? row.pass);
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      passed !== total ||
      (native &&
        (row.failed !== 0 ||
          row.skipped !== 0 ||
          row.cancelled !== 0 ||
          row.todo !== 0)) ||
      (!native &&
        ((row.failed ?? row.fail) !== 0 || (row.skipped ?? row.skip) !== 0)) ||
      ["failed", "fail", "skipped", "skip", "cancelled", "todo"].some(
        (k) => k in row && row[k] !== 0,
      ) ||
      ["pass", "passed", "total", "tests"].some(
        (k) => k in row && row[k] !== total,
      )
    ) {
      errors.push("Invalid, missing or incomplete test counts for " + name);
    }
  }
  return errors;
}
