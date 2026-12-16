import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { selectDiligenceExcerpts } from "./r38";
import {
  type DiligenceSource,
  rankDiligenceSources,
  readPdfPassages,
} from "./retrieve";
import { triageDiligenceQuestion } from "./triage";

test("triages incoming questions by the diligence topic and deadline cues", () => {
  assert.deepEqual(
    triageDiligenceQuestion("Urgent: confirm FY25 revenue and EBITDA."),
    { category: "Financial", priority: "high" },
  );
  assert.deepEqual(
    triageDiligenceQuestion(
      "Does the SOC 2 report cover encryption and privacy?",
    ),
    { category: "Security & privacy", priority: "medium" },
  );
  assert.deepEqual(triageDiligenceQuestion("Is this still available?"), {
    category: "General diligence",
    priority: "medium",
  });
});

test("extracts exact text and page coordinates from a real PDF", async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([612, 792]).drawText("The sales process began in January.", {
    x: 50,
    y: 720,
    size: 11,
    font,
  });
  const quote = "Annual recurring revenue was $12 million for FY 2025.";
  pdf.addPage([612, 792]).drawText(quote, { x: 60, y: 700, size: 11, font });
  const bytes = await pdf.save();
  const { passages, pagesRead, partial } = await readPdfPassages(bytes, 1, 2);
  assert.equal(pagesRead, 1);
  assert.equal(partial, true);
  assert.equal(passages.length, 1);
  const [passage] = passages;
  assert.equal(passage.quote, quote);
  assert.equal(passage.page, 2);
  assert.equal(passage.bounds[0], 60);
  assert.ok(passage.bounds[2] > passage.bounds[0]);
  assert.ok(passage.bounds[3] > passage.bounds[1]);

  const expired = await readPdfPassages(bytes, 2, null, 0);
  assert.deepEqual(expired, { passages: [], pagesRead: 0, partial: true });
});

const source: DiligenceSource = {
  quote: "Annual recurring revenue was $12 million for FY 2025.",
  bounds: [60, 80, 310, 100],
  page: 2,
  roomDocumentId: "financials",
  documentName: "Financials.pdf",
  versionId: "published-version",
  versionNumber: 3,
};

test("returns matching excerpts and abstains when the source has no relevant text", () => {
  const unrelated = {
    ...source,
    quote: "The company's security policies require encryption.",
    page: 4,
  };
  assert.deepEqual(
    rankDiligenceSources("What was the annual recurring revenue?", [
      unrelated,
      source,
    ]),
    [source],
  );
  assert.deepEqual(
    rankDiligenceSources("What is the cash balance?", [unrelated, source]),
    [],
  );
});

test("accepts only valid R38 IDs and always returns the original excerpts", () => {
  assert.deepEqual(selectDiligenceExcerpts([source], { ids: [1, 1] }), [
    source,
  ]);
  assert.deepEqual(selectDiligenceExcerpts([source], { ids: [] }), []);
  assert.equal(selectDiligenceExcerpts([source], { ids: [2] }), null);
  assert.equal(
    selectDiligenceExcerpts([source], { ids: [1], answer: "A guess" }),
    null,
  );
});
