import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const suite = /\.(?:spec|verify|test)\.[cm]?[jt]sx?$/;
const executable = /\.(?:[cm]?[jt]sx?|prisma|sql|pipe|datasource)$/;
const controls =
  /^(?:\.github\/(?:workflows\/|actions\/|rulesets\/|CODEOWNERS$|scripts\/|security\/|pull_request_template\.md$)|\.npmrc$|\.semgrepignore$|\.prettierignore$|\.eslint|next\.config\.|tsconfig.*\.json$|scripts\/ci\/|ci\/|AGENTS\.md$|CONTRIBUTING\.md$)/;
const suppressed =
  /\b(?:test|it|describe|suite|context)\s*(?:\.\s*(?:skip|only|todo)\s*\(|\[\s*["'](?:skip|only|todo)["']\s*\])|\b(?:skip|todo|only)\s*:\s*(?!false\b)\S|\b(?:xit|xdescribe|fit|fdescribe)\s*\(|\bprocess\.exit\s*\(/;
const secret =
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{70,}|AKIA[0-9A-Z]{16}|sk_live_[A-Za-z0-9]{20,})/;
const placeholder =
  /\b(?:TODO|FIXME)\b|(?:throw\s+(?:new\s+)?Error|Promise\.reject)\(\s*["'`][^"'`]*(?:not implemented|todo|placeholder)|\b(?:return|status\()\s*501\b/i;
const override =
  /@ts-(?:ignore|nocheck|expect-error)|eslint-disable|nosemgrep|(?:istanbul|c8|node:coverage)\s+(?:ignore|disable)|ignoreBuildErrors\s*:\s*true|ignoreDuringBuilds\s*:\s*true/;
const proof = /\b(?:assert|strict|expect)(?:\.[\w]+)*\s*\(/;
const trivial =
  /\b(?:assert|strict)(?:\.ok)?\s*\(\s*true\s*[,)]|\b(?:assert|strict)\.(?:strictEqual|equal|deepEqual|deepStrictEqual)\(\s*([\w.]+)\s*,\s*\1\s*[,)]/;

// This module is also run from the trusted base in a job without any PR
// checkout. Treat all head blobs and event fields as data, never as scripts.
export function inspectChanges(changes) {
  const failures = [],
    sensitive = [],
    tests = [];
  let code = false;
  for (const {
    path,
    added,
    removed,
    exists = true,
    oldText,
    newText,
  } of changes) {
    const isTest = suite.test(path);
    if (executable.test(path) && !isTest) code = true;
    const fail = (msg) => failures.push(path + " — " + msg);
    if (
      /(^|\/)\.env(?:$|\.)/.test(path) &&
      !path.endsWith(".example") &&
      exists
    )
      fail("environment file");
    if (path.includes("\n") || path.includes("\r"))
      throw Error("Line breaks in filenames are forbidden");
    if (secret.test(added)) fail("possible live credential");
    if (/^prisma\/migrations\//.test(path) && oldText !== undefined)
      fail("deployed migration changed");
    if (isTest) {
      if (!exists) fail("deleted test suite");
      if (suppressed.test(added) || override.test(added))
        fail("skipped, focused or suppressed test");
      if (trivial.test(added)) fail("constant or self-comparison assertion");
      if (proof.test(added)) tests.push(path);
      if (oldText === undefined && !proof.test(added))
        fail("new suite lacks an assertion");
      if (
        removed.trim() ||
        (oldText !== undefined && !newText?.startsWith(oldText))
      )
        sensitive.push(path);
    } else {
      if (controls.test(path)) sensitive.push(path);
      if (executable.test(path) && !path.startsWith(".github/scripts/")) {
        if (placeholder.test(added)) fail("unfinished implementation marker");
        if (override.test(added)) fail("analysis or coverage suppression");
      }
    }
    if (
      path === "package.json" &&
      (!exists ||
        !isDeepStrictEqual(
          JSON.parse(oldText ?? "{}").scripts,
          JSON.parse(newText).scripts,
        ))
    )
      sensitive.push(path);
    if (
      /^\.github\/workflows\//.test(path) &&
      (!exists || /continue-on-error:\s*true|\|\|\s*true\b/.test(added))
    )
      fail("workflow deletion or failure suppression");
  }
  if (code && !tests.length)
    failures.push("Executable changes require a new test assertion");
  return { failures, sensitive, tests };
}

export function linkedIssue(body) {
  return (body ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .match(/\b(?:refs?|fixes|closes|resolves)\s+#([1-9]\d*)\b/i)?.[1];
}

export function checkEvidence(body, sha, tests) {
  const errors = [];
  body = (body ?? "").replace(/<!--[\s\S]*?-->/g, "");
  if (!body?.includes(sha) || !linkedIssue(body))
    errors.push("Reference an issue and the full tested head SHA");
  const lines = (body ?? "").split(/\r?\n/);
  const checklist = readFileSync(
    new URL("../pull_request_template.md", import.meta.url),
    "utf8",
  )
    .split(/\r?\n/)
    .filter((line) => line.startsWith("- [ ] "));
  const completed = checklist.filter(
    (line) =>
      lines.includes(line.replace("[ ]", "[x]")) ||
      lines.includes(line.replace("[ ]", "[X]")),
  );
  if (
    completed.length < 6 ||
    completed.length !== checklist.length ||
    lines.some((line) => /^- \[ \] /.test(line))
  )
    errors.push("Complete all required checklist items");
  for (const title of [
    "Scope",
    "Acceptance evidence",
    "Reproduction",
    "Verification",
    "Risks and rollout",
  ]) {
    const start = lines.indexOf("## " + title);
    const content = [];
    for (
      let i = start + 1;
      i < lines.length && !lines[i].startsWith("## ");
      i++
    )
      content.push(lines[i]);
    if (start < 0 || content.join(" ").trim().length < 30)
      errors.push("Missing evidence in " + title);
  }
  if (
    /Replace with one row|Provide the actual test path|Describe an observed failure|List actual commands|State simulated and live|<full SHA>/.test(
      body ?? "",
    )
  )
    errors.push("Replace template prompts with evidence");
  if (
    !/verify:ci/.test(body) ||
    !/\d+ (?:tests|passed|passing|checks)/i.test(body)
  )
    errors.push("Include actual verification commands and counts");
  if (
    tests.length &&
    !tests.some((test) =>
      lines.some((line) => line.startsWith("|") && line.includes(test)),
    )
  )
    errors.push("Link acceptance evidence to a changed test path");
  return errors;
}

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

export function compare(base, head) {
  for (const ref of [base, head])
    if (!/^[a-f0-9]{40}$/.test(ref)) throw Error("Expected full commit SHA");
  const paths = git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    base,
    head,
    "--",
  )
    .split("\0")
    .filter(Boolean);
  const tracked = (ref) =>
    new Set(git("ls-tree", "-r", "--name-only", "-z", ref).split("\0"));
  const before = tracked(base),
    after = tracked(head);
  return paths.map((path) => {
    const diff = git(
      "--literal-pathspecs",
      "diff",
      "--no-renames",
      "--no-textconv",
      "--no-ext-diff",
      "-U0",
      base,
      head,
      "--",
      path,
    );
    const lines = diff.split("\n").slice(4);
    const text = (sign) =>
      lines
        .filter((line) => line.startsWith(sign))
        .map((line) => line.slice(1))
        .join("\n");
    const read = (ref) =>
      suite.test(path) || path === "package.json"
        ? git("cat-file", "blob", ref + ":" + path)
        : "";
    return {
      path,
      added: text("+"),
      removed: text("-"),
      exists: after.has(path),
      oldText: before.has(path) ? read(base) : undefined,
      newText: after.has(path) ? read(head) : undefined,
    };
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const { head, base, body } = event.pull_request;
  const result = inspectChanges(compare(base.sha, head.sha));
  const errors = [
    ...result.failures,
    ...checkEvidence(body, head.sha, result.tests),
  ];
  if (result.sensitive.length && process.env.POLICY_REVIEWED !== "true") {
    errors.push(
      "Independent maintainer review required on this exact head for changes to controls or existing tests: " +
        result.sensitive.join(", "),
    );
  }
  if (errors.length) throw Error(errors.join("\n"));
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      "issue=" + linkedIssue(body) + "\n",
    );
  console.log(
    "Verified protected files, test changes and evidence on",
    head.sha,
  );
}
