import { z } from "zod";

import { INDEX_BATCH_STATUSES } from "./types";

export const indexBatchStatusSchema = z.enum(INDEX_BATCH_STATUSES);

export const unstructuredFileInputSchema = z.object({
  originalFilename: z.string().trim().min(1).max(512),
  relativePath: z.string().trim().max(1024).optional(),
  mimeType: z.string().trim().max(255).optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  categoryHint: z.string().trim().max(128).optional(),
});

export const createIndexBatchSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(256),
  dataroomId: z.string().trim().min(1).max(128),
  files: z.array(unstructuredFileInputSchema).min(1).max(5000),
  processingSecs: z.number().int().nonnegative().max(86_400).optional(),
});

export const updateIndexBatchSchema = z.object({
  id: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128),
  status: indexBatchStatusSchema,
  expectedVersion: z.number().int().positive(),
  note: z.string().trim().max(1000).optional(),
});

export const listIndexBatchesQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  dataroomId: z.string().trim().min(1).max(128).optional(),
  status: indexBatchStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const deleteIndexBatchQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128),
});
