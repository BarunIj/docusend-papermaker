#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateTestReport } from "../../.github/scripts/coverage.mjs";

export { validateTestReport };

const MASTER_TRACKER_ISSUES = new Set([1, 10, 11, 15, 20, 105, 106, 107]);

const REQUIRED_PR_SECTIONS = [
  "## Scope",
  "## Acceptance evidence",
  "## Reproduction",
  "## Verification",
  "## Risks and rollout",
  "## Required checklist",
];

const SPOOFABLE_HEADERS = [
  "x-tenant-id",
  "x-actor-roles",
  "x-actor-permissions",
  "x-actor-id",
];

const FORBIDDEN_CRYPTO_PATTERNS = [
  /\bfnv1a\b/i,
  /\b2166136261\b/,
  /\b16777619\b/,
  /createHash\(\s*["']md5["']\s*\)/i,
  /createHash\(\s*["']sha1["']\s*\)/i,
];

const FORBIDDEN_SUPPRESSION_PATTERNS = [
  new RegExp("\\b(?:it|test|describe)\\." + "skip\\s*\\("),
  new RegExp("\\b(?:it|test|describe)\\." + "only\\s*\\("),
  /continue-on-error\s*:\s*true/i,
  new RegExp("\\b(?:TO" + "DO|FIX" + "ME)\\b"),
];

export function validatePrBody(bodyText) {
  const errors = [];
  const text = String(bodyText || "").replace(/<!--[\s\S]*?-->/g, "");
  if (!text.trim()) {
    return ["PR body is empty."];
  }

  for (const heading of REQUIRED_PR_SECTIONS) {
    if (!text.split(/\r?\n/).includes(heading)) {
      errors.push(`Missing required PR section: ${heading}`);
    }
  }

  const unchecked = text.match(/^\s*-\s*\[\s\]\s+.+$/gm) || [];
  if (unchecked.length > 0) {
    errors.push(
      `Found ${unchecked.length} unchecked checklist item(s) in PR body.`,
    );
  }

  const checked = text.match(/^\s*-\s*\[[xX]\]\s+.+$/gm) || [];
  if (checked.length === 0) {
    errors.push("PR body must contain completed checklist items (- [x]).");
  }

  const closingRegex =
    /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:(?:https:\/\/github\.com\/)?BarunIj\/docusend-papermaker(?:\/issues\/|#)|#)(\d+)\b/gi;
  let match;
  while ((match = closingRegex.exec(text)) !== null) {
    const issueNum = Number(match[1]);
    if (MASTER_TRACKER_ISSUES.has(issueNum)) {
      errors.push(
        `Forbidden closing keyword "${match[0]}" for master tracker #${issueNum}. Use "Part of #${issueNum}" and "Refs #${issueNum}" instead.`,
      );
    }
  }

  if (
    !/\b(?:401|403|409|denied|unauthorized|forbidden|negative)\b/i.test(text)
  ) {
    errors.push(
      "PR body must document negative-path or denial proof (e.g., 401/403/409 or unauthorized/denied test evidence).",
    );
  }

  return errors;
}

export function validateDiff(diffText) {
  const errors = [];
  const lines = String(diffText || "").split(/\r?\n/);
  let currentFile = "";

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }
    const added = line.slice(1);
    const isGateSelf =
      currentFile === "scripts/ci/verify-pr-evidence.mjs" ||
      currentFile === "scripts/ci/verify-pr-evidence.test.ts" ||
      currentFile.startsWith("docs/engineering/") ||
      currentFile.endsWith(".md");
    if (isGateSelf) {
      continue;
    }

    for (const pattern of FORBIDDEN_SUPPRESSION_PATTERNS) {
      if (pattern.test(added)) {
        errors.push(
          `Forbidden suppression or incomplete marker in ${currentFile || "diff"}: ${added.trim()}`,
        );
      }
    }

    if (
      currentFile.startsWith("app/api/") &&
      !currentFile.includes(".test.") &&
      !currentFile.includes("docusend-auth")
    ) {
      const lower = added.toLowerCase();
      for (const hdr of SPOOFABLE_HEADERS) {
        if (
          lower.includes(`headers.get("${hdr}")`) ||
          lower.includes(`headers.get('${hdr}')`) ||
          lower.includes(`headers["${hdr}"]`) ||
          lower.includes(`headers['${hdr}']`)
        ) {
          errors.push(
            `Spoofable raw auth header "${hdr}" read directly in API route ${currentFile}. Use lib/api/v2/docusend-auth.ts instead.`,
          );
        }
      }
    }

    if (
      !currentFile.endsWith(".md") &&
      !currentFile.includes(".test.") &&
      !currentFile.includes(".spec.")
    ) {
      for (const cryptoPat of FORBIDDEN_CRYPTO_PATTERNS) {
        if (cryptoPat.test(added)) {
          errors.push(
            `Weak or placeholder cryptography detected in ${currentFile || "diff"}: ${added.trim()}`,
          );
        }
      }
    }
  }

  return errors;
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pr-body" && argv[i + 1]) {
      opts.prBody = argv[++i];
    } else if (arg === "--diff" && argv[i + 1]) {
      opts.diff = argv[++i];
    } else if (arg === "--test-report" && argv[i + 1]) {
      opts.testReport = argv[++i];
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.prBody && !opts.diff && !opts.testReport) {
    console.error(
      "Usage: node scripts/ci/verify-pr-evidence.mjs [--pr-body <file>] [--diff <file>] [--test-report <file>]",
    );
    process.exit(1);
  }

  const allErrors = [];
  if (opts.prBody) {
    const content = fs.readFileSync(path.resolve(opts.prBody), "utf8");
    allErrors.push(...validatePrBody(content));
  }
  if (opts.diff) {
    const content = fs.readFileSync(path.resolve(opts.diff), "utf8");
    allErrors.push(...validateDiff(content));
  }
  if (opts.testReport) {
    const content = fs.readFileSync(path.resolve(opts.testReport), "utf8");
    allErrors.push(...validateTestReport(content));
  }

  if (allErrors.length > 0) {
    console.error("PR verification gate FAILED:");
    for (const err of allErrors) {
      console.error(` - ${err}`);
    }
    process.exit(1);
  }

  console.log("PR verification gate PASSED.");
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
