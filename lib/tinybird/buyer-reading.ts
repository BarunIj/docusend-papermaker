import { z } from "zod";

import { tinybird } from "./client";

export const BUYER_READING_PAGE_LIMIT = 8_000;

export const publishBuyerReading = tinybird.buildIngestEndpoint({
  datasource: "buyer_reading_events__v1",
  event: z.object({
    event_id: z.string(),
    dataroom_id: z.string(),
    view_id: z.string(),
    link_id: z.string(),
    document_id: z.string(),
    version_number: z.number().int().min(1).max(65_535),
    page_number: z.number().int().positive().max(4_294_967_295),
    sample_time: z.number().int().positive(),
    duration_ms: z.number().int().min(1_000).max(15_000),
  }),
});

const readingPage = z.object({
  view_id: z.string(),
  link_id: z.string(),
  document_id: z.string(),
  version_number: z.number().int().positive(),
  page_number: z.number().int().positive(),
  active_ms: z.number().nonnegative(),
  first_at: z.number(),
  last_at: z.number(),
});

export type BuyerReadingPage = z.infer<typeof readingPage>;

export const getBuyerReadingPages = tinybird.buildPipe({
  pipe: "get_buyer_reading_pages__v1",
  parameters: z.object({
    dataroomId: z.string(),
    viewIds: z.string(),
    since: z.number().int(),
    until: z.number().int(),
  }),
  data: readingPage,
});
