import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";

import { checkInventory, checkRun, requiredCases } from "./coverage.mjs";
import { compareAdvisories } from "./dependencies.mjs";
import { checkEvidence, inspectChanges, linkedIssue } from "./guard.mjs";

function runFixture(name, file) {
  const script =
    'import {runTests} from "./.github/scripts/run-tests.mjs";runTests(process.argv[1],[process.argv[2]]);';
  const env = { ...process.env, RUNNER_TEMP: dirname(file) };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      script,
      name,
      relative(process.cwd(), file),
    ],
    { encoding: "utf8", env },
  );
}

const implementation = {
  path: "lib/revenue.ts",
  added: "export function price(input) {return input.price;}",
  removed: "",
};
const suite = {
  path: "lib/revenue.test.ts",
  added: "assert.equal(price(item), 15);",
  removed: "",
};

test("missing tests, skipped cases, discarded assertions and disabled controls are rejected or require independent approval", () => {
  const inspect = (...changes) => inspectChanges([implementation, ...changes]);
  assert.deepEqual(inspect(suite).failures, []);
  assert.match(inspect().failures.join(), /require a new test assertion/);
  for (const invalid of [
    { ...suite, exists: false },
    { ...suite, added: "test." + "skip('price', verify); " + suite.added },
    { ...suite, added: "test." + "only('price', verify); " + suite.added },
    { ...suite, added: "assert." + "ok(true);" },
    { ...suite, added: "assert." + "equal(value, value);" },
    { ...suite, added: "// changed a comment" },
    {
      path: "lib/unfinished.ts",
      added: 'throw new Error("Not implemented");',
      removed: "",
    },
    { path: "lib/hidden.ts", added: "// @ts-" + "nocheck", removed: "" },
    {
      path: ".github/workflows/ci.yml",
      exists: false,
      added: "",
      removed: "jobs:",
    },
    { path: ".env.local", added: "KEY=fixture", removed: "" },
  ]) {
    assert.ok(inspect(suite, invalid).failures.length > 0, invalid.path);
  }
  const weakened = {
    ...suite,
    oldText: suite.added,
    newText: "assert.ok(result);",
    added: "assert.ok(result);",
    removed: suite.added,
  };
  const controls = {
    path: ".github/scripts/coverage.mjs",
    added: "const minimum = 0;",
    removed: "const minimum = 90;",
  };
  assert.deepEqual(inspect(weakened, controls).sensitive, [
    suite.path,
    controls.path,
  ]);
});

test("evidence must match the exact commit, checklist and a changed assertion", () => {
  const template = readFileSync(".github/pull_request_template.md", "utf8");
  const sha = "a".repeat(40);
  const proof = template
    .split("## Required checklist")[1]
    .replaceAll("- [ ]", "- [x]");
  const body = [
    "## Scope",
    "Refs #15 for the new server-side pricing behavior.",
    "## Acceptance evidence",
    "| Reject incorrect amounts | Denied | " + suite.path + " |",
    "## Reproduction",
    "Before this fix a negative amount was charged.",
    "## Verification",
    sha + " npm run verify:ci -- origin/main, 4 tests passed",
    "## Risks and rollout",
    "Tested a sandbox only and verified rollback.",
    "## Required checklist" + proof,
  ].join("\n");
  assert.deepEqual(checkEvidence(body, sha, [suite.path]), []);
  assert.equal(linkedIssue("<!-- Refs #999 -->\n" + body), "15");
  assert.equal(linkedIssue("Refs #0 or closes #abc"), undefined);
  for (const text of [
    template,
    body.replace(sha, "stale"),
    body.replace("Refs #15", "<!-- Refs #15 -->"),
    body.replace(suite.path, "no tests"),
    body.replace("[x]", "[ ]"),
  ]) {
    assert.ok(checkEvidence(text, sha, [suite.path]).length > 0);
  }
});

test("actual Node reporter detects empty suites and runtime skips despite a successful runner exit", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quality-negative-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "fixture.test.mjs");
  const program =
    'import test from "node:test";import assert from "node:assert/strict";';
  for (const [name, src] of [
    ["empty", ""],
    [
      "skipped",
      "test('runtime omission', t=>t." + "skip('deliberate fixture'));",
    ],
    ["pending", "test." + "todo('pending fixture');"],
  ]) {
    writeFileSync(file, program + src);
    // Capture subprocess output separately so nested TAP cannot mask the parent.
    const result = runFixture(name, file);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /incomplete test results|skipped or pending/);
  }
  writeFileSync(
    file,
    program + "test('broken result',()=>assert.equal(1+1,3));",
  );
  const broken = runFixture("wrong-output", file);
  assert.notEqual(broken.status, 0);
  assert.match(broken.stdout, /broken result/);
  writeFileSync(file, program + "test('actual case',()=>assert.equal(1+1,2));");
  const passed = runFixture("valid", file);
  assert.equal(passed.status, 0, passed.stderr);
});

test("per-file coverage rejects a missing module, missing results and reduced branch coverage", () => {
  const path = "lib/example.ts";
  const name = "example.test.ts";
  const report = {
    cases: [],
    files: { [name]: { tests: 2, passed: 2 } },
    coverage: { [path]: [91, 82, 90] },
  };
  const targets = { [path]: [90, 80, 85] };
  checkRun(report, [name], targets);
  assert.throws(
    () => checkRun(report, ["missing.test.ts"], targets),
    /incomplete/,
  );
  assert.throws(
    () => checkRun({ ...report, coverage: {} }, [name], targets),
    /no execution/,
  );
  report.coverage[path][1] = 79;
  assert.throws(() => checkRun(report, [name], targets), /Insufficient/);
});

test("dependency changes cannot introduce a new advisory or vulnerable install location", () => {
  const report = (url, nodes = ["node_modules/pkg"]) => ({
    auditReportVersion: 2,
    metadata: { vulnerabilities: { total: 1 } },
    vulnerabilities: { pkg: { nodes, via: [{ url, severity: "high" }] } },
  });
  compareAdvisories(report("old"), report("old"));
  assert.throws(
    () => compareAdvisories(report("old"), report("new")),
    /New dependency/,
  );
  assert.throws(
    () =>
      compareAdvisories(
        report("old"),
        report("old", ["node_modules/other/node_modules/pkg"]),
      ),
    /New dependency/,
  );
  assert.throws(() => compareAdvisories(report("old"), {}), /usable report/);
});

test("removing a suite or failing to register the two PDF recovery cases cannot pass", () => {
  const browser = ".github/scripts/public.browser.test.cjs";
  const suites = Object.keys(requiredCases);
  checkInventory(suites);
  assert.throws(
    () => checkInventory(suites.filter((file) => file !== browser)),
    /Missing mandatory suite/,
  );
  const cases = (count) => ({
    cases: [],
    files: { [browser]: { tests: count, passed: count } },
  });
  checkRun(cases(8), [browser]);
  assert.throws(() => checkRun(cases(7), [browser]), /incomplete test results/);
  assert.throws(() => checkRun(cases(5), [browser]), /incomplete test results/);
  assert.throws(() => checkRun(cases(3), [browser]), /incomplete test results/);
});
