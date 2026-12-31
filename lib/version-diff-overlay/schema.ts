import { z } from "zod";

export const versionDiffStatusSchema = z.enum([
  "READY",
  "REVIEWED",
  "ARCHIVED",
  "DEGRADED",
]);

export const semanticBlockDeltaSchema = z.object({
  page: z.number().int().positive(),
  blockId: z.string().min(1).max(64),
  changeType: z.enum(["ADDED", "REMOVED", "MODIFIED"]),
  summary: z.string().min(1).max(500),
  pixelDiffRatio: z.number().min(0).max(1),
});

export const createVersionDiffSchema = z
  .object({
    teamId: z.string().min(1).max(128),
    idempotencyKey: z.string().min(4).max(128),
    documentId: z.string().min(1).max(128),
    fromVersion: z.number().int().positive(),
    toVersion: z.number().int().positive(),
    renderLatencyMs: z.number().int().min(1).max(10_000).default(420),
    structuralBlockAligned: z.boolean().default(true),
    deltas: z.array(semanticBlockDeltaSchema).min(1).max(200),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((v) => v.toVersion > v.fromVersion, {
    message: "toVersion must be strictly greater than fromVersion",
    path: ["toVersion"],
  });

export const patchVersionDiffSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: versionDiffStatusSchema,
  reason: z.string().max(256).optional(),
});

export const listVersionDiffQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  documentId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteVersionDiffQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateVersionDiffInput = z.infer<typeof createVersionDiffSchema>;
export type PatchVersionDiffInput = z.infer<typeof patchVersionDiffSchema>;
