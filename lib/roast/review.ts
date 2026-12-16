import { z } from "zod";

export const MAX_PAGES = 20;
export const MAX_PDF_MB = 20;
// 20 JPEG data URLs plus JSON framing fit within the API's 4 MB body limit.
export const MAX_PREVIEW_LENGTH = 180_000;
export const MAX_PREVIEW_EDGE = 1280;
export const JPEG_PREFIX = "data:image/jpeg;base64,";

export const documentKind = z.enum(["pitch deck", "proposal"]);
export type DocumentKind = z.infer<typeof documentKind>;

const feedback = z
  .string()
  .trim()
  .refine((text) => text.length > 0 && text.length <= 500);

export const reviewSchema = z.object({
  summary: feedback,
  pages: z.array(
    z.object({
      page: z.number().int(),
      title: feedback,
      clarity: feedback,
      metrics: feedback,
      callToAction: feedback,
    }),
  ),
});

export type Review = z.infer<typeof reviewSchema>;

export function reviewFor(pageCount: number) {
  // Never attach feedback to the wrong preview or silently drop pages.
  return reviewSchema.refine(
    ({ pages }) =>
      pages.length === pageCount &&
      pages.every((item, index) => item.page === index + 1),
  );
}
