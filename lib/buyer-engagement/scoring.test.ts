import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";

import type { BuyerReadingPage } from "@/lib/tinybird/buyer-reading";

import {
  type BuyerDocumentVersion,
  type BuyerVisit,
  DAY_MS,
  analyzeBuyerEngagement,
  expectedReadingSeconds,
} from "./scoring";
import { pageWordCount, pdfPageWordCount } from "./word-count";

const now = Date.UTC(2026, 11, 16);
const version: BuyerDocumentVersion = {
  documentId: "finance",
  roomDocumentId: "room-finance",
  name: "Financial statements",
  versionNumber: 1,
  numPages: 10,
  wordCounts: new Map([
    [1, 40],
    [2, 520],
  ]),
};

function visit(id: string, email: string, daysAgo = 2): BuyerVisit {
  return {
    id,
    email,
    viewedAt: now - daysAgo * DAY_MS,
    roomViewId: id,
    documentId: version.documentId,
    linkId: "link",
  };
}

function observation(
  entry: BuyerVisit,
  page: number,
  seconds: number,
): BuyerReadingPage {
  const timestamp = entry.viewedAt + page * 60_000;
  return {
    view_id: entry.id,
    link_id: entry.linkId,
    document_id: entry.documentId,
    version_number: 1,
    page_number: page,
    first_at: timestamp,
    last_at: timestamp,
    active_ms: seconds * 1_000,
  };
}

test("extracts an aggregate word count from a PDF page with a safe fallback", async () => {
  const generated = await PDFDocument.create();
  const font = await generated.embedFont(StandardFonts.Helvetica);
  generated
    .addPage()
    .drawText("2025 revenue increased", { x: 40, y: 740, font });
  const { PDFDocument: MuPdfDocument } = await import("mupdf");
  const pdf = new MuPdfDocument(await generated.save());
  const page = pdf.loadPage(0);
  try {
    assert.equal(pdfPageWordCount(page), 3);
    assert.equal(pageWordCount({ wordCount: 3 }), 3);
    assert.equal(pageWordCount({ scaleFactor: 2 }), null);
    assert.equal(pageWordCount({ wordCount: 0 }), null);
    assert.equal(expectedReadingSeconds(undefined), 20);
  } finally {
    page.destroy();
    pdf.destroy();
  }
});

test("normalizes equal dwell by density and bounds repeated page time", () => {
  const sparse = visit("sparse", "short@example.com");
  const dense = visit("dense", "dense@example.com");
  const skew = visit("skew", "skew@example.com");
  const result = analyzeBuyerEngagement({
    visits: [sparse, dense, skew],
    versions: [version],
    pages: [
      observation(sparse, 1, 20),
      observation(dense, 2, 20),
      observation(skew, 1, 100_000),
      { ...observation(skew, 2, 15), link_id: "other-link" },
      observation(skew, 999, 15),
    ],
    now,
    limited: false,
  });
  const byEmail = new Map(result.buyers.map((row) => [row.email, row]));
  assert.ok(byEmail.get(sparse.email)!.score > byEmail.get(dense.email)!.score);
  assert.equal(byEmail.get(skew.email)?.pages, 1);
  assert.ok(
    byEmail.get(skew.email)!.activeSeconds <=
      2 * expectedReadingSeconds(40) + 1,
  );
});

test("requires separated room visits to count a return", () => {
  const first = visit("first", "buyer@example.com");
  const refresh = {
    ...first,
    id: "refresh",
    roomViewId: "new-cookie",
    viewedAt: first.viewedAt + 60_000,
  };
  const returnVisit = visit("return", first.email, 1);
  const result = analyzeBuyerEngagement({
    visits: [first, refresh, returnVisit],
    versions: [version],
    pages: [
      observation(first, 1, 20),
      observation(refresh, 1, 20),
      observation(returnVisit, 1, 20),
    ],
    now,
    limited: false,
  });
  assert.equal(result.buyers[0].visits, 2);
  assert.equal(result.buyers[0].pages, 1);
  assert.equal(result.buyers[0].densityPages, 1);
});

function cohort(period: "prior" | "recent", count: number, exits: number) {
  const visits = Array.from({ length: count }, (_, i) =>
    visit(
      `${period}-${i}`,
      `${period}-${i}@example.com`,
      period === "prior" ? 40 : 2,
    ),
  );
  return {
    visits,
    pages: visits.flatMap((entry, i) => [
      observation(entry, 1, 12),
      observation(entry, i < exits ? 2 : 10, 12),
    ]),
  };
}

test("flags a material increase using aggregated, disjoint cohorts", () => {
  const prior = cohort("prior", 25, 4);
  const recent = cohort("recent", 25, 20);
  const result = analyzeBuyerEngagement({
    visits: [...prior.visits, ...recent.visits],
    pages: [...prior.pages, ...recent.pages],
    versions: [version],
    now,
    limited: false,
  });
  assert.equal(result.comparedDocuments, 1);
  assert.deepEqual(result.dropOffs, [
    {
      roomDocumentId: "room-finance",
      documentName: "Financial statements",
      versionNumber: 1,
      earlyExitPercent: 80,
      priorEarlyExitPercent: 16,
      buyers: 25,
      priorBuyers: 25,
      commonExitPage: 2,
    },
  ]);
});

test("withholds comparisons for small, incomplete or version-mismatched cohorts", () => {
  const small = cohort("prior", 19, 2);
  const prior = cohort("prior", 25, 4);
  const recent = cohort("recent", 25, 20);
  assert.equal(
    analyzeBuyerEngagement({
      visits: [...small.visits, ...recent.visits],
      pages: [...small.pages, ...recent.pages],
      versions: [version],
      now,
      limited: false,
    }).comparedDocuments,
    0,
  );

  assert.equal(
    analyzeBuyerEngagement({
      visits: [...prior.visits, ...recent.visits],
      pages: [...prior.pages, ...recent.pages],
      versions: [version],
      now,
      limited: true,
    }).dropOffs.length,
    0,
  );

  assert.equal(
    analyzeBuyerEngagement({
      visits: [...prior.visits, ...recent.visits],
      pages: [
        ...prior.pages,
        ...recent.pages.map((page) => ({ ...page, version_number: 2 })),
      ],
      versions: [version, { ...version, versionNumber: 2 }],
      now,
      limited: false,
    }).comparedDocuments,
    0,
  );
});
