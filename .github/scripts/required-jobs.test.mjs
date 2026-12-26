import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// Exercise the exact jq program in the required job. The fixture supplies
// only the event and job results. No checkout or GitHub credential is used.
const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
const expression = workflow.match(
  /jq -e --arg event "\$GITHUB_EVENT_NAME" '([\s\S]*?)' <<< "\$RESULTS"/,
)?.[1];

function evaluate(event, jobs) {
  assert.ok(expression, "The required CI decision could not be located.");
  const result = spawnSync("jq", ["-e", "--arg", "event", event, expression], {
    input: JSON.stringify(jobs),
    encoding: "utf8",
    timeout: 5000,
  });
  assert.ifError(result.error);
  // jq returns 1 for false. Parse or execution errors must fail the test.
  assert.ok([0, 1].includes(result.status), result.stderr);
  return result.status === 0;
}

const success = { result: "success" };
const completed = {
  evidence: success,
  gate: success,
  policy: success,
  security: success,
  verification: success,
  windows: success,
};

test("a PR requires six successful jobs in the same run", () => {
  assert.equal(evaluate("pull_request", completed), true);
  for (const name of Object.keys(completed)) {
    for (const result of [
      "skipped",
      "cancelled",
      "failure",
      "in_progress",
      null,
    ]) {
      assert.equal(
        evaluate("pull_request", { ...completed, [name]: { result } }),
        false,
        name + " " + result,
      );
    }
    const missing = { ...completed };
    delete missing[name];
    assert.equal(evaluate("pull_request", missing), false, name + " missing");
  }
});

test("other CI events still require the entire non-PR verification set", () => {
  const published = { ...completed, policy: { result: "skipped" } };
  for (const event of ["push", "merge_group", "workflow_dispatch"]) {
    assert.equal(evaluate(event, published), true);
    for (const name of [
      "security",
      "verification",
      "windows",
      "evidence",
      "gate",
    ]) {
      assert.equal(
        evaluate(event, { ...published, [name]: { result: "skipped" } }),
        false,
      );
    }
  }
});
