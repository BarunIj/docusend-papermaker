import { z } from "zod";

export const canaryHoneypotStatusSchema = z.enum([
  "ARMED",
  "LEAK_DETECTED",
  "RETIRED",
  "DEGRADED",
]);

export const createCanaryHoneypotTrapSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  documentId: z.string().min(1).max(128),
  buyerId: z.string().min(1).max(128),
  variantSlots: z.number().int().min(1).max(12).default(4),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchCanaryHoneypotTrapSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: canaryHoneypotStatusSchema,
  leakSourceNote: z.string().max(256).optional(),
});

export const listCanaryHoneypotTrapQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  documentId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteCanaryHoneypotTrapQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateCanaryHoneypotTrapInput = z.infer<
  typeof createCanaryHoneypotTrapSchema
>;
export type PatchCanaryHoneypotTrapInput = z.infer<
  typeof patchCanaryHoneypotTrapSchema
>;
