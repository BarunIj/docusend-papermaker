import assert from "node:assert/strict";
import test from "node:test";

import { analyzeBuyerEngagement } from "./scoring";

test("a full 24,000-page reporting window stays within CPU and heap budgets", (t) => {
  const now = Date.now();
  const visits = Array.from({ length: 500 }, (_, i) => ({
    id: "view-" + i,
    roomViewId: "room-" + i,
    linkId: "link",
    documentId: "doc",
    email: "buyer-" + i + "@example.invalid",
    viewedAt: now - 1000000,
  }));
  const pages = visits.flatMap((visit) =>
    Array.from({ length: 48 }, (_, i) => ({
      view_id: visit.id,
      link_id: visit.linkId,
      document_id: visit.documentId,
      version_number: 1,
      page_number: i + 1,
      active_ms: 10000,
      first_at: visit.viewedAt + i * 15000,
      last_at: visit.viewedAt + i * 15000 + 10000,
    })),
  );
  const before = process.memoryUsage().heapUsed;
  const start = performance.now();
  const { buyers } = analyzeBuyerEngagement({
    visits,
    pages,
    now,
    limited: false,
    versions: [
      {
        documentId: "doc",
        roomDocumentId: "room-doc",
        name: "Report",
        versionNumber: 1,
        numPages: 48,
        wordCounts: new Map(),
      },
    ],
  });
  const elapsed = performance.now() - start;
  const memory = Math.max(0, process.memoryUsage().heapUsed - before);
  t.diagnostic(
    "24,000 pages in " +
      Math.round(elapsed) +
      " ms, net heap growth " +
      Math.round(memory / 1024) +
      " KiB",
  );
  assert.equal(buyers.length, 500);
  assert.ok(
    buyers.every(
      (row) => row.pages === 48 && row.activeSeconds === 480 && row.score > 0,
    ),
  );
  assert.ok(elapsed < 3000, "Report generation exceeded three seconds");
  assert.ok(
    memory < 128 * 1024 * 1024,
    "Report required over 128 MiB of additional heap",
  );
});
