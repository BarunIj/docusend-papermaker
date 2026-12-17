import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { check, resolveConfig } from "prettier";

import { checkInventory, coverageTargets } from "./coverage.mjs";
import { checkDependencies } from "./dependencies.mjs";
import { checkDatabase, repositoryFiles, selectTests } from "./policy.mjs";
import { output, runTests } from "./run-tests.mjs";

// Keep the failing gate visible even when raw runner logs are unavailable.
// Avoid echoing tool output, credentials or attacker-controlled filenames.
let stage = "Repository and disposable database checks";
if (process.env.GITHUB_ACTIONS === "true")
  process.on("exit", (code) => {
    if (code !== 0)
      console.error("::error::" + stage + " failed (exit " + code + ")");
  });

const ref =
  process.argv[2] ||
  (process.env.GITHUB_EVENT_NAME === "workflow_dispatch" ? "HEAD^" : undefined);
if (!ref)
  throw new Error(
    "Provide a comparison base, e.g. npm run verify:ci -- origin/main",
  );
const { files, changes, base } = repositoryFiles(ref);
const tests = selectTests(files, changes);
checkInventory(tests);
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
  stage = [command, ...args].join(" ");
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

stage = "Prettier formatting";
await formatChecks();
stage = "Locked dependency comparison";
checkDependencies(base, output);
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
stage = "Regression tests and module coverage";
runTests(
  "regression",
  tests.filter((path) => !isBrowser(path)),
  coverageTargets(base, changes),
);
run("npm", "run", "lint");
run("tsc", "--noEmit");
run("npm", "run", "build");
stage = "Production HTTP and browser tests";
runTests("browser", tests.filter(isBrowser));
