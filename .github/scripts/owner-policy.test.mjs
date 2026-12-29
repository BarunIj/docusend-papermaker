import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(".github/workflows/policy.yml", "utf8");
const filter = workflow.match(
  /if jq -e --arg sha "\$HEAD_SHA" --arg actor "\$GITHUB_ACTOR_ID" '([\s\S]*?)' "\$GITHUB_EVENT_PATH"/,
)?.[1];
const sha = "a".repeat(40);
const owner = { id: 203858417, login: "BarunIj", type: "User" };
const repo = { id: 1473278438, fork: false };

function event() {
  return {
    repository: { ...repo, owner: { ...owner } },
    sender: { ...owner },
    pull_request: {
      user: { ...owner },
      base: { repo: { ...repo } },
      head: { repo: { ...repo }, sha },
      body: "Verification for " + sha,
    },
  };
}

function eligible(payload, actor = String(owner.id)) {
  assert.ok(filter, "Exercise the exact workflow filter");
  const result = spawnSync(
    "jq",
    ["-e", "--arg", "sha", sha, "--arg", "actor", actor, filter],
    {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.ifError(result.error);
  assert.ok([0, 1].includes(result.status), result.stderr);
  return result.status === 0;
}

test("personal owner may submit evidence on the current in-repository revision", () => {
  assert.equal(eligible(event()), true);
});
test("reject a different workflow actor", () => {
  assert.equal(eligible(event(), "125"), false);
});
for (const [name, change] of Object.entries({
  "other repository": (p) => (p.repository.id = 5),
  organization: (p) => (p.repository.owner.type = "Organization"),
  "transferred repository": (p) => (p.repository.owner.id = 6),
  "other author": (p) => (p.pull_request.user.id = 10),
  bot: (p) => (p.sender.type = "Bot"),
  "impersonated login": (p) => (p.sender.id = 9),
  "different base": (p) => (p.pull_request.base.repo.id = 7),
  fork: (p) => (p.pull_request.head.repo.fork = true),
  "different head repository": (p) => (p.pull_request.head.repo.id = 11),
  "deleted source repository": (p) => (p.pull_request.head.repo = null),
  "stale revision": (p) => (p.pull_request.head.sha = "b".repeat(40)),
  "stale evidence": (p) => (p.pull_request.body = "Earlier " + "b".repeat(40)),
})) {
  test("owner path rejects " + name, () => {
    const payload = event();
    change(payload);
    assert.equal(eligible(payload), false);
  });
}
