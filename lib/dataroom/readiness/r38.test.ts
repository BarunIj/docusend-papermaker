import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { reviewReadinessGaps } from "./r38";
import { presentReadiness } from "./room";
import { createReadinessChecklist } from "./templates";

test("local sector scoring proposes only in-room evidence and leaves coverage unchanged", async (t) => {
  const checklist = createReadinessChecklist("general")!;
  const report = presentReadiness(
    {
      id: "private-room",
      name: "Room",
      isFrozen: false,
      readiness: null,
      folders: [],
      documents: [],
    },
    checklist,
    0,
    true,
    [
      {
        type: "document",
        id: "sensitive-id",
        name: "Charter.pdf",
        version: "private-version",
        versionNumber: 1,
        updatedAt: new Date().toISOString(),
        folderId: null,
        orderIndex: 1,
        hierarchicalIndex: "1",
        folderPath: "Restricted",
      },
    ],
  );
  assert.equal(report.results[0].status, "missing");
  const requests: string[] = [];
  const match = { item: 0, document: 0, score: 90 };
  let matches = [match];
  let redirect = false;
  const worker = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(body);
    if (redirect) {
      res.writeHead(302, { Location: "/unexpected" });
      return res.end();
    }
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ matches }) } }],
      }),
    );
  });
  await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
  const saved = { ...process.env };
  t.after(() => {
    worker.close();
    process.env = saved;
  });
  const address = worker.address();
  assert.ok(address && typeof address !== "string");
  process.env.LOCAL_R38_PORT = String(address.port);
  process.env.LOCAL_R38_MODEL = "fixture";
  delete process.env.READINESS_R38_ENABLED;
  assert.equal(await reviewReadinessGaps(report), report);
  assert.equal(requests.length, 0);
  process.env.READINESS_R38_ENABLED = "true";
  const ranked = await reviewReadinessGaps(report);
  assert.equal(ranked.results[0].status, "review");
  assert.equal(ranked.results[0].localMatchScore, 90);
  assert.equal(ranked.results[0].evidence[0].id, "sensitive-id");
  assert.equal(ranked.summary.missing, report.summary.missing - 1);
  assert.equal(ranked.summary.needsReview, report.summary.needsReview + 1);
  assert.equal(ranked.summary.coveragePercent, report.summary.coveragePercent);
  assert.equal(
    ranked.summary.confirmedPercent,
    report.summary.confirmedPercent,
  );
  assert.equal(requests.length, 1);
  assert.match(requests[0], /Charter.pdf/);
  assert.doesNotMatch(
    requests[0],
    /sensitive-id|private-version|Restricted|private-room/,
  );
  for (const invalid of [
    [{ ...match, document: 1 }],
    [{ ...match, score: 150 }],
    [match, match],
    [{ ...match, item: 500 }],
  ]) {
    matches = invalid;
    assert.equal(await reviewReadinessGaps(report), report);
  }
  redirect = true;
  assert.equal(await reviewReadinessGaps(report), report);
  assert.equal(requests.length, 6);
  process.env.LOCAL_R38_PORT = address.port + "@example.invalid";
  assert.equal(await reviewReadinessGaps(report), report);
  assert.equal(requests.length, 6);
});
