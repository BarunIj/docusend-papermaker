import assert from "node:assert/strict";
import test from "node:test";

import { estimateReadingTimes } from "./r38";
import {
  type BuyerDocumentVersion,
  analyzeBuyerEngagement,
  expectedReadingSeconds,
} from "./scoring";

test("R38 adjusts reading depth using only distinct word-count bands, with a bounded fallback", async (t) => {
  const saved = { ...process.env };
  t.after(() => {
    process.env = saved;
  });
  delete process.env.BUYER_ENGAGEMENT_R38_ENABLED;
  process.env.LOCAL_R38_PORT = "8787";
  process.env.LOCAL_R38_MODEL = "offline";
  const version: BuyerDocumentVersion = {
    documentId: "private-document",
    name: "secret.pdf",
    roomDocumentId: "private-room-entry",
    versionNumber: 1,
    numPages: 5,
    wordCounts: new Map([
      [1, 100],
      [2, 120],
      [3, 99],
      [4, 0],
    ]),
  };
  let seconds = [30, 35];
  const requests: RequestInit[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options: RequestInit) => {
      requests.push(options);
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ seconds }) } }],
      });
    },
  );
  assert.equal(await estimateReadingTimes([version]), undefined);
  assert.equal(requests.length, 0);
  process.env.BUYER_ENGAGEMENT_R38_ENABLED = "true";
  const times = await estimateReadingTimes([version]);
  assert.ok(times);
  assert.equal(times.get(100), 30);
  assert.equal(times.has(0), false);
  assert.equal(requests.length, 1);
  const payload = JSON.parse(String(requests[0].body));
  assert.deepEqual(JSON.parse(payload.messages[1].content), {
    wordCounts: [100, 125],
  });
  assert.equal(requests[0].redirect, "error");
  const now = Date.now();
  const input = {
    now,
    limited: false,
    versions: [version],
    visits: [
      {
        id: "view",
        roomViewId: "room",
        linkId: "link",
        documentId: version.documentId,
        email: "reader@example.invalid",
        viewedAt: now - 60_000,
      },
    ],
    pages: [
      {
        view_id: "view",
        link_id: "link",
        document_id: version.documentId,
        version_number: 1,
        page_number: 1,
        active_ms: 28000,
        first_at: now - 30000,
        last_at: now,
      },
    ],
  };
  assert.ok(expectedReadingSeconds(100) > 30);
  const local = analyzeBuyerEngagement({ ...input, readingTimes: times });
  const standard = analyzeBuyerEngagement(input);
  assert.ok(local.buyers[0].score > standard.buyers[0].score);
  assert.equal(local.buyers[0].activeSeconds, standard.buyers[0].activeSeconds);
  for (const invalid of [[30], [30, 35, 40], [32, 31], [8, 40], [35, 500]]) {
    seconds = invalid;
    assert.equal(await estimateReadingTimes([version]), undefined);
  }
});
