import { z } from "zod";

import { QA_THREAD_STATUSES } from "./types";

export const qaThreadStatusSchema = z.enum(QA_THREAD_STATUSES);

export const anchorCoordinatesSchema = z.object({
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});

export const anchorTextQuoteSchema = z.object({
  exact: z.string().trim().min(1).max(2000),
  prefix: z.string().max(500).optional(),
  suffix: z.string().max(500).optional(),
});

export const pageAnchorSchema = z
  .object({
    coordinates: anchorCoordinatesSchema.nullable().optional(),
    textQuote: anchorTextQuoteSchema.nullable().optional(),
  })
  .refine((value) => Boolean(value.coordinates) || Boolean(value.textQuote), {
    message:
      "Anchor must provide either coordinate bounds or a textQuote fallback.",
  });

export const createQaThreadSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(255),
  documentId: z.string().trim().min(1).max(255),
  bidderGroupId: z.string().trim().min(1).max(255),
  pageNumber: z.number().int().min(1).max(100000),
  anchor: pageAnchorSchema,
  questionText: z.string().trim().min(1).max(5000),
  pageText: z.string().max(200000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateQaThreadSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(255),
  expectedVersion: z.number().int().min(1),
  bidderGroupId: z.string().trim().min(1).max(255).optional(),
  status: qaThreadStatusSchema.optional(),
  questionText: z.string().trim().min(1).max(5000).optional(),
  answerText: z.string().trim().min(1).max(10000).optional(),
  anchor: pageAnchorSchema.optional(),
  pageText: z.string().max(200000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const listQaThreadsQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(255).optional(),
  bidderGroupId: z.string().trim().min(1).max(255).optional(),
  pageNumber: z.coerce.number().int().min(1).max(100000).optional(),
  status: qaThreadStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const deleteQaThreadSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(255),
  bidderGroupId: z.string().trim().min(1).max(255).optional(),
});
