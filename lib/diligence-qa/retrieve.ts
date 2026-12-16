import type { Rect } from "mupdf";

export type DiligencePassage = {
  page: number;
  bounds: Rect;
  quote: string;
};

export type DiligenceSource = DiligencePassage & {
  roomDocumentId: string;
  documentName: string;
  versionId: string;
  versionNumber: number;
};

const STOP_WORDS = new Set(
  "about after also an and answer are before been being but can could did diligence doc document does file for from give had has have how into is it many me more much of on or our page please provide should show some tell than that the their there these they this those to under us was we were what when where which who why will with would you your".split(
    " ",
  ),
);

const MAX_EXCERPT_LENGTH = 420;
const WORDS = new RegExp("[\\p{L}\\p{N}]+", "gu");

export function diligenceTerms(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().normalize("NFKC").match(WORDS) ?? [])
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
      .map((word) => (word.length > 4 ? word.replace(/s$/, "") : word)),
  );
}

export async function readPdfPassages(
  bytes: Uint8Array,
  maxPages: number,
  preferredPage: number | null = null,
  deadline = Infinity,
): Promise<{
  passages: DiligencePassage[];
  pagesRead: number;
  partial: boolean;
}> {
  const { PDFDocument } = await import("mupdf");
  const pdf = new PDFDocument(bytes);
  const passages: DiligencePassage[] = [];
  let pagesRead = 0;

  try {
    const totalPages = pdf.countPages();
    const pages = new Set<number>();
    if (maxPages > 0 && preferredPage && preferredPage <= totalPages) {
      pages.add(preferredPage);
    }
    for (let page = 1; page <= totalPages && pages.size < maxPages; page++) {
      pages.add(page);
    }

    for (const page of pages) {
      if (Date.now() >= deadline) break;
      const pdfPage = pdf.loadPage(page - 1);
      try {
        const text = pdfPage.toStructuredText();
        try {
          let quote = "";
          let bounds: Rect | undefined;
          let line = "";
          let lineBounds: Rect;
          let saved = 0;

          const savePassage = () => {
            if (bounds && quote && saved < 120) {
              passages.push({ page, bounds, quote });
              saved++;
            }
            quote = "";
            bounds = undefined;
          };

          text.walk({
            beginLine: (rect) => {
              lineBounds = rect;
              line = "";
            },
            onChar: (character) => {
              if (line.length < MAX_EXCERPT_LENGTH) line += character;
            },
            endLine: () => {
              const extracted = line.trim();
              if (!extracted) return;
              if (quote.length + extracted.length + 1 > MAX_EXCERPT_LENGTH) {
                savePassage();
              }
              quote = quote ? `${quote}\n${extracted}` : extracted;
              bounds = bounds
                ? [
                    Math.min(bounds[0], lineBounds[0]),
                    Math.min(bounds[1], lineBounds[1]),
                    Math.max(bounds[2], lineBounds[2]),
                    Math.max(bounds[3], lineBounds[3]),
                  ]
                : lineBounds;
            },
            endTextBlock: savePassage,
          });
        } finally {
          text.destroy();
        }
        pagesRead++;
      } finally {
        pdfPage.destroy();
      }
    }

    return { passages, pagesRead, partial: pagesRead < totalPages };
  } finally {
    pdf.destroy();
  }
}

export function rankDiligenceSources(
  question: string,
  sources: DiligenceSource[],
): DiligenceSource[] {
  const terms = diligenceTerms(question);
  if (terms.size === 0) return [];

  const minimumOverlap = Math.min(terms.size, 2);
  const ranked = sources.flatMap((source) => {
    const words = diligenceTerms(source.quote);
    const overlap = [...terms].filter((word) => words.has(word)).length;
    if (overlap < minimumOverlap) return [];
    return [{ source, score: overlap / (1 + words.size / 100) }];
  });
  ranked.sort((a, b) => b.score - a.score);

  const byPage = new Map<string, DiligenceSource>();
  for (const { source } of ranked) {
    const pageKey = `${source.versionId}:${source.page}`;
    if (!byPage.has(pageKey)) byPage.set(pageKey, source);
    if (byPage.size === 8) break;
  }
  return [...byPage.values()];
}
