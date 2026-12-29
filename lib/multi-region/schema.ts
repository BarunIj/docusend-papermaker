import { z } from "zod";

import { REGIONAL_SHARD_STATUSES, SUPPORTED_REGIONS } from "./types";

export const regionalShardStatusSchema = z.enum(REGIONAL_SHARD_STATUSES);

export const regionCodeSchema = z.enum(SUPPORTED_REGIONS);

function validateUniqueReplicas(
  replicaRegions: string[],
  ctx: z.RefinementCtx,
  homeRegion?: string,
): void {
  const seen = new Set<string>();
  for (const region of replicaRegions) {
    if (seen.has(region)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["replicaRegions"],
        message: `Duplicate replica region "${region}" is not allowed.`,
      });
    }
    seen.add(region);
    if (homeRegion && region === homeRegion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["replicaRegions"],
        message: `Replica regions cannot include homeRegion "${homeRegion}".`,
      });
    }
  }
}

export const createRegionalShardSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    idempotencyKey: z
      .string()
      .trim()
      .min(1, "idempotencyKey is required")
      .max(128),
    homeRegion: regionCodeSchema,
    replicaRegions: z
      .array(regionCodeSchema)
      .min(1, "At least one replica region is required")
      .max(SUPPORTED_REGIONS.length - 1),
    ttfbP95Ms: z.number().int().positive().max(10_000).default(48),
    status: regionalShardStatusSchema.default("ACTIVE_ACTIVE"),
    payloadJson: z.record(z.unknown()).default({}),
  })
  .superRefine((data, ctx) => {
    validateUniqueReplicas(data.replicaRegions, ctx, data.homeRegion);
  });

export const updateRegionalShardSchema = z
  .object({
    id: z.string().trim().min(1, "id is required").max(128),
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    expectedVersion: z.number().int().positive(),
    homeRegion: regionCodeSchema.optional(),
    replicaRegions: z
      .array(regionCodeSchema)
      .min(1, "At least one replica region is required")
      .max(SUPPORTED_REGIONS.length - 1)
      .optional(),
    ttfbP95Ms: z.number().int().positive().max(10_000).optional(),
    status: regionalShardStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.replicaRegions) {
      validateUniqueReplicas(data.replicaRegions, ctx, data.homeRegion);
    }
    if (
      data.homeRegion === undefined &&
      data.replicaRegions === undefined &&
      data.ttfbP95Ms === undefined &&
      data.status === undefined &&
      data.payloadJson === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "At least one mutable field must be provided for update.",
      });
    }
  });

export const deleteRegionalShardSchema = z.object({
  id: z.string().trim().min(1, "id is required").max(128),
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  expectedVersion: z.number().int().positive().optional(),
});

export const listRegionalShardsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  homeRegion: regionCodeSchema.optional(),
  status: regionalShardStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
