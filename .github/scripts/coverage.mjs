import { execFileSync } from "node:child_process";

// Count registered cases as well as skip events. Conditional registration can
// silently remove cases without a skip event, even with a successful process.
export const requiredCases = {
  ".github/scripts/bidder-postgres.test.cjs": 1,
  ".github/scripts/buyer-engagement.test.cjs": 1,
  ".github/scripts/buyer-reading-route.test.cjs": 1,
  ".github/scripts/clickhouse.test.mjs": 1,
  ".github/scripts/diligence.test.cjs": 1,
  ".github/scripts/nda-pages.test.cjs": 1,
  ".github/scripts/policy.test.mjs": 3,
  ".github/scripts/portable.test.mjs": 2,
  ".github/scripts/public.browser.test.cjs": 5,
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
