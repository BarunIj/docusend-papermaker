import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function advisories(report) {
  if (
    report?.auditReportVersion !== 2 ||
    !report.vulnerabilities ||
    !Number.isInteger(report.metadata?.vulnerabilities?.total) ||
    report.error
  )
    throw Error("npm audit returned no usable report");
  const risks = new Set();
  for (const [name, item] of Object.entries(report.vulnerabilities)) {
    for (const issue of item.via) {
      if (typeof issue === "string") continue;
      for (const path of item.nodes)
        risks.add(
          [name, path, issue.url ?? issue.source, issue.severity].join(" "),
        );
    }
  }
  if (report.metadata.vulnerabilities.total > 0 && !risks.size)
    throw Error("Missing dependency advisory details");
  return risks;
}

export function compareAdvisories(previous, current) {
  const old = advisories(previous);
  const added = [...advisories(current)].filter((item) => !old.has(item));
  if (added.length) throw Error("New dependency exposure\n" + added.join("\n"));
}

function audit(manifest, lock) {
  const root = mkdtempSync(join(tmpdir(), "docusend-audit-"));
  try {
    writeFileSync(join(root, "package.json"), manifest);
    writeFileSync(join(root, "package-lock.json"), lock);
    const result = spawnSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      [
        "audit",
        "--package-lock-only",
        "--ignore-scripts",
        "--json",
        "--registry=https://registry.npmjs.org",
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "" },
        maxBuffer: 32 * 1024 * 1024,
        timeout: 120000,
      },
    );
    if (result.error || ![0, 1].includes(result.status))
      throw Error("npm audit failed " + (result.error ?? result.status));
    const report = JSON.parse(result.stdout);
    advisories(report);
    return report;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function checkDependencies(base, outDir) {
  const files = ["package.json", "package-lock.json"];
  const current = files.map((file) => readFileSync(file, "utf8"));
  const before = base
    ? files.map((file) =>
        execFileSync("git", ["show", base + ":" + file], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        }),
      )
    : null;
  const report = audit(...current);
  console.log("Current npm advisories", report.metadata.vulnerabilities);
  writeFileSync(
    join(outDir, "dependency-audit.json"),
    JSON.stringify(report, null, 2),
  );
  if (!before) {
    console.warn(
      "Use the full base reference to compare dependencies before submission.",
    );
    return;
  }
  const previous = before.every((text, index) => text === current[index])
    ? report
    : audit(...before);
  compareAdvisories(previous, report);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  checkDependencies(process.argv[2], process.env.RUNNER_TEMP ?? tmpdir());
