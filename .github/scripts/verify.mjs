import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { check, resolveConfig } from "prettier";

import { checkDatabase, repositoryFiles, selectTests } from "./policy.mjs";

const ref = process.argv[2];
if (
  !ref &&
  ["pull_request", "merge_group"].includes(process.env.GITHUB_EVENT_NAME)
) {
  throw new Error("The base commit is required for a pull request.");
}
const { files, changes, base } = repositoryFiles(ref);
const tests = selectTests(files, changes);
checkDatabase(
  process.env.POSTGRES_PRISMA_URL,
  process.env.POSTGRES_PRISMA_URL_NON_POOLING,
);

// Keep local builds and hosted checks on the same non-production origins.
Object.assign(process.env, {
  NEXT_TELEMETRY_DISABLED: "1",
  NEXTAUTH_URL: "http://localhost:3000",
  NEXTAUTH_SECRET: "local-ci-only",
  NEXT_PUBLIC_BASE_URL: "http://localhost:3000",
  NEXT_PUBLIC_MARKETING_URL: "http://localhost:3000",
  NEXT_PUBLIC_APP_BASE_HOST: "localhost",
  NEXT_PUBLIC_WEBHOOK_BASE_HOST: "webhook.localhost",
  NEXT_PUBLIC_UPLOAD_TRANSPORT: parseEnv(readFileSync(".env.example", "utf8"))
    .NEXT_PUBLIC_UPLOAD_TRANSPORT,
  HANKO_API_KEY: "local-ci-only",
  NEXT_PUBLIC_HANKO_TENANT_ID: "local-ci",
  STRIPE_SECRET_KEY: "local-ci-only",
  STRIPE_SECRET_KEY_OLD: "local-ci-only",
});

function run(command, ...args) {
  console.log("$", command, ...args);
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(command, "failed", result.signal ?? result.status);
    process.exit(result.status ?? 1);
  }
}

async function formatChecks() {
  const required = new Set([
    "README.md",
    "DEPENDENCY_AUDIT.md",
    "package.json",
    "docker-compose.local.yml",
    ".github/workflows/ci.yml",
  ]);
  const paths = new Set([...required, ...(changes ?? [])]);
  const problems = [];
  for (const filepath of paths) {
    if (
      !required.has(filepath) &&
      (!files.includes(filepath) ||
        !/\.(?:[cm]?[jt]sx?|ya?ml|md|css)$/.test(filepath) ||
        filepath.endsWith(".min.js"))
    )
      continue;
    const options = { ...(await resolveConfig(filepath)), filepath };
    if (await check(readFileSync(filepath, "utf8"), options)) continue;
    // Leave unrelated formatting in older files alone. New files and files
    // that were clean on the base must pass the repository's formatter.
    if (base && !required.has(filepath)) {
      let previous;
      try {
        previous = execFileSync("git", ["show", base + ":" + filepath], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch {
        /* A new file has no base version. */
      }
      if (previous !== undefined && !(await check(previous, options))) {
        console.warn("Existing formatting debt:", filepath);
        continue;
      }
    }
    problems.push(filepath);
  }
  if (problems.length)
    throw new Error("Run Prettier on " + problems.join(", "));
}

function runTests(name, paths) {
  if (!paths.length) throw new Error("No " + name + " tests found.");
  const reports =
    process.env.GITHUB_ACTIONS === "true"
      ? [
          "--test-reporter=spec",
          "--test-reporter-destination=stdout",
          "--test-reporter=junit",
          "--test-reporter-destination=" +
            process.env.RUNNER_TEMP +
            "/" +
            name +
            ".xml",
        ]
      : [];
  run(
    process.execPath,
    "--import",
    "tsx",
    "--test",
    "--test-concurrency=1",
    ...reports,
    ...paths,
  );
}

await formatChecks();
run("prisma", "validate");
run("prisma", "migrate", "deploy");
run("prisma", "migrate", "deploy");
run("prisma", "migrate", "status");
run(
  "prisma",
  "migrate",
  "diff",
  "--from-schema-datasource",
  "prisma/schema",
  "--to-schema-datamodel",
  "prisma/schema",
  "--exit-code",
);
const isBrowser = (path) => path.includes(".browser.test.");
runTests(
  "regression",
  tests.filter((path) => !isBrowser(path)),
);
run("npm", "run", "lint");
run("tsc", "--noEmit");
run("npm", "run", "build");
runTests("browser", tests.filter(isBrowser));
