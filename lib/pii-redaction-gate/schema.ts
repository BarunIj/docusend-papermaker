import { z } from "zod";

export const piiRedactionGateStatusSchema = z.enum([
  "BLOCKED",
  "APPROVED",
  "ALLOWLISTED",
  "DEGRADED",
]);

export const piiFindingCategorySchema = z.enum([
  "SSN",
  "EMAIL",
  "PAYMENT_CARD",
  "MNPI",
]);

export const piiFindingSchema = z.object({
  id: z.string().min(1).max(128),
  category: piiFindingCategorySchema,
  ruleId: z.string().min(1).max(64),
  maskedMatch: z.string().min(1).max(256),
  startIndex: z.number().int().min(0),
  endIndex: z.number().int().min(0),
  allowlisted: z.boolean(),
  reason: z.string().max(500).optional(),
});

export const createScanSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
  content: z.string().min(1).max(250_000),
  allowlist: z.array(z.string().trim().min(1).max(256)).max(100).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateScanStatusSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: piiRedactionGateStatusSchema,
  reason: z.string().trim().max(500).optional(),
});

export const deleteScanSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export const listScansQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  status: piiRedactionGateStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateScanPayload = z.infer<typeof createScanSchema>;
export type UpdateScanStatusPayload = z.infer<typeof updateScanStatusSchema>;
export type DeleteScanPayload = z.infer<typeof deleteScanSchema>;
export type ListScansQuery = z.infer<typeof listScansQuerySchema>;
