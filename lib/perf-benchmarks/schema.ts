import { z } from "zod";

export const perfBenchmarkStatusSchema = z.enum([
  "ACTIVE",
  "VERIFIED",
  "REGRESSED",
  "DEGRADED",
]);

export const cacheStrategySchema = z.enum([
  "SINGLEFLIGHT_LRU",
  "EDGE_STALE_WHILE_REVALIDATE",
  "REDIS_READ_THROUGH",
  "STREAMING_CHUNKED",
]);

export const createPerfBenchmarkSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  routeKey: z.string().min(1).max(256),
  cacheStrategy: cacheStrategySchema.default("SINGLEFLIGHT_LRU"),
  baselineP95Ms: z.number().int().min(1).max(60_000),
  optimizedP95Ms: z.number().int().min(1).max(60_000),
  cacheHitRatio: z.number().min(0).max(1).default(0.85),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchPerfBenchmarkSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: perfBenchmarkStatusSchema,
  optimizedP95Ms: z.number().int().min(1).max(60_000).optional(),
  cacheHitRatio: z.number().min(0).max(1).optional(),
});

export const listPerfBenchmarksQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  routeKey: z.string().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deletePerfBenchmarkQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreatePerfBenchmarkInput = z.infer<
  typeof createPerfBenchmarkSchema
>;
export type PatchPerfBenchmarkInput = z.infer<typeof patchPerfBenchmarkSchema>;
export type ListPerfBenchmarksQuery = z.infer<
  typeof listPerfBenchmarksQuerySchema
>;
