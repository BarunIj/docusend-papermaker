import { z } from "zod";

export const platformBindingStatusSchema = z.enum([
  "CONNECTED",
  "STANDALONE_FALLBACK",
  "DEGRADED",
  "DISCONNECTED",
]);

export const supportedPlatformSchema = z.enum([
  "P2_SIGNET_DOCUMENT_CLOUD",
  "P1_MERIDIAN_REVENUE_OS",
  "P6_STRATAIQ_INTELLIGENCE_CLOUD",
]);

export const createPlatformBindingSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  platformId: supportedPlatformSchema.default("P2_SIGNET_DOCUMENT_CLOUD"),
  zedToken: z.string().min(4).max(256).optional(),
  hopOverheadMs: z.number().int().min(1).max(2000).default(14),
  peerReachable: z.boolean().default(true),
  workflowRepos: z
    .array(z.enum(["R01", "R33", "R34", "R35", "R43", "R24"]))
    .min(1)
    .max(6)
    .default(["R01", "R43", "R34", "R33", "R35", "R24"]),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchPlatformBindingSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  bindingStatus: platformBindingStatusSchema,
  zedToken: z.string().min(4).max(256).optional(),
  reason: z.string().max(256).optional(),
});

export const listPlatformBindingQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  platformId: supportedPlatformSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deletePlatformBindingQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreatePlatformBindingInput = z.infer<
  typeof createPlatformBindingSchema
>;
export type PatchPlatformBindingInput = z.infer<
  typeof patchPlatformBindingSchema
>;
