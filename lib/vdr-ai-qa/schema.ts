import { z } from "zod";
import { VdrAiQaError } from "./types";

export const vdrChunkSchema = z.object({
  documentId: z.string().trim().min(1).max(128),
  pageNumber: z.number().int().min(1).max(10000),
  snippet: z.string().trim().min(1).max(2000),
  lexicalRank: z.number().int().min(1).max(10000),
  vectorRank: z.number().int().min(1).max(10000),
});

export const createVdrAiQaSchema = z.object({
  dataroomId: z.string().trim().min(1).max(128),
  question: z.string().trim().min(3).max(2000),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
  allowedDocumentIds: z.array(z.string().trim().min(1).max(128)).max(500),
  candidateChunks: z.array(vdrChunkSchema).min(1).max(200),
  simulateProviderFailure: z.boolean().optional(),
});

export const patchVdrAiQaSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["COMPLETED", "DEGRADED_COMPLETED", "ARCHIVED"]),
  reviewerNote: z.string().trim().max(1000).optional(),
});

export const listVdrAiQaQuerySchema = z.object({
  dataroomId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteVdrAiQaQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export function parseVdrSchema<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new VdrAiQaError(
      400,
      "VALIDATION_ERROR",
      "Invalid request payload.",
      {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
    );
  }
  return parsed.data;
}
