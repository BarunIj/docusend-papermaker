import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const testFile = /\.(test|verify|spec)\.[cm]?[jt]sx?$/;
const implementation = /\.(?:[cm]?[jt]sx?|prisma|sql|pipe|datasource)$/;

export function checkDatabase(connection, direct) {
  const url = new URL(connection || "postgresql://invalid");
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/[a-zA-Z0-9_]+_test$/.test(url.pathname) ||
    url.search ||
    url.hash ||
    connection !== direct
  ) {
    throw new Error(
      "Use the same disposable localhost PostgreSQL database ending in _test for both Prisma URLs, without query parameters.",
    );
  }
}

export function selectTests(files, changes) {
  const suites = files.filter((file) => testFile.test(file)).sort();
  if (!suites.length) throw new Error("No regression tests found.");
  if (changes) {
    const changed = new Set(changes);
    const production = changes.filter(
      (path) => implementation.test(path) && !testFile.test(path),
    );
    if (production.length && !suites.some((path) => changed.has(path))) {
      throw new Error(
        "Code or schema changed without a new or updated regression test. Add a .test, .spec or .verify file that exercises the change.",
      );
    }
  }
  return suites;
}

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function paths(...args) {
  return git(...args)
    .split("\0")
    .filter(Boolean);
}

export function repositoryFiles(ref) {
  const tracked = paths("ls-files", "-z").filter((path) => existsSync(path));
  const added = paths("ls-files", "-z", "--others", "--exclude-standard");
  const files = [...tracked, ...added];
  if (!ref) return { files };
  const base = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  ).trim();
  execFileSync("git", ["diff", "--check", base, "--"], { stdio: "inherit" });
  const changes = [
    ...paths("diff", "--name-only", "--no-renames", "-z", base, "--"),
    ...added,
  ];
  return { files, changes, base };
}
