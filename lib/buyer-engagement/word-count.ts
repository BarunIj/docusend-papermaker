import type { Page } from "mupdf";

const WORD = new RegExp("[\\p{L}\\p{N}]+", "gu");
const MAX_WORDS = 2_000;

export function pdfPageWordCount(page: Page): number | undefined {
  try {
    const text = page.toStructuredText();
    try {
      let words = 0;
      for (const _word of text.asText().matchAll(WORD)) {
        words++;
        if (words === MAX_WORDS) break;
      }
      return words;
    } finally {
      text.destroy();
    }
  } catch {
    return undefined;
  }
}

export function pageWordCount(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== "object" || !("wordCount" in metadata))
    return null;
  const { wordCount } = metadata;
  return typeof wordCount === "number" &&
    Number.isSafeInteger(wordCount) &&
    wordCount > 0
    ? Math.min(MAX_WORDS, wordCount)
    : null;
}
