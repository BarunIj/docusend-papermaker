import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkRun, validateTestReport } from "./coverage.mjs";

export const output =
  process.env.RUNNER_TEMP ?? mkdtempSync(join(tmpdir(), "docusend-results-"));

export function runTests(name, paths, targets = {}) {
  if (!paths.length) throw Error("No " + name + " tests found");
  const report = join(output, name + "-evidence.json");
  const modules = Object.keys(targets);
  const args = [
    "--import",
    "tsx",
    "--test",
    "--test-concurrency=1",
    "--test-timeout=120000",
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=./.github/scripts/evidence.mjs",
    "--test-reporter-destination=" + join(output, name + ".xml"),
  ];
  if (modules.length) {
    args.push("--experimental-test-coverage");
    for (const file of modules)
      args.push("--test-coverage-include=**/" + file.replaceAll("[", "[[]"));
  }
  const child = spawnSync(process.execPath, [...args, ...paths], {
    stdio: "inherit",
    env: { ...process.env, DOCUSEND_TEST_REPORT: report },
  });
  if (child.error || child.status !== 0)
    throw Error(
      name + " failed " + (child.error ?? child.signal ?? child.status),
    );
  const evidence = JSON.parse(readFileSync(report, "utf8"));
  checkRun(evidence, paths, targets);
  const errors = validateTestReport(evidence);
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "Verified",
    paths.length,
    "suites and",
    modules.length,
    "module thresholds in",
    report,
  );
}
