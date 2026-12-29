import { z } from "zod";

export const triageStatusSchema = z.enum([
  "ANSWERED",
  "ESCALATED",
  "REJECTED",
  "DEGRADED",
]);

export const pageCoordinateCitationSchema = z.object({
  documentId: z.string().trim().min(1, "documentId is required").max(200),
  pageNumber: z.number().int().min(1, "pageNumber must be >= 1"),
  x: z.number().finite().min(0),
  y: z.number().finite().min(0),
  width: z.number().finite().positive("width must be > 0"),
  height: z.number().finite().positive("height must be > 0"),
  excerpt: z.string().trim().min(1, "citation excerpt is required").max(4000),
});

export const createDiligenceQaTriageSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(256),
  bidderGroupId: z.string().trim().min(1, "bidderGroupId is required").max(128),
  questionText: z.string().trim().min(1, "questionText is required").max(4000),
  extractiveAnswer: z
    .string()
    .trim()
    .min(1, "extractiveAnswer is required")
    .max(8000),
  citations: z.array(pageCoordinateCitationSchema).default([]),
  triageLatencyMins: z.number().int().min(0).max(100_000).optional(),
  status: triageStatusSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const updateDiligenceQaTriageSchema = z.object({
  id: z.string().trim().min(1, "id is required").max(128),
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  expectedVersion: z
    .number()
    .int()
    .min(1, "expectedVersion must be a positive integer"),
  status: triageStatusSchema.optional(),
  extractiveAnswer: z.string().trim().min(1).max(8000).optional(),
  citations: z.array(pageCoordinateCitationSchema).optional(),
  triageLatencyMins: z.number().int().min(0).max(100_000).optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const listDiligenceQaTriageQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  bidderGroupId: z.string().trim().min(1).max(128).optional(),
  status: triageStatusSchema.optional(),
});

export const deleteDiligenceQaTriageQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export type CreateDiligenceQaTriagePayload = z.infer<
  typeof createDiligenceQaTriageSchema
>;
export type UpdateDiligenceQaTriagePayload = z.infer<
  typeof updateDiligenceQaTriageSchema
>;
