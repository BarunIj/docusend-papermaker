import { z } from "zod";

export const AiTraceStatusSchema = z.enum([
  "COMPLETED",
  "DEGRADED",
  "BLOCKED",
  "ARCHIVED",
]);

export const ParetoWeightsSchema = z
  .object({
    quality: z.number().min(0).max(1).default(0.5),
    cost: z.number().min(0).max(1).default(0.3),
    latency: z.number().min(0).max(1).default(0.2),
  })
  .refine((w) => w.quality + w.cost + w.latency > 0, {
    message: "At least one Pareto weight must be greater than 0",
  });

export const RoutingRequestSchema = z.object({
  teamId: z.string().min(1).max(128).optional(),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128, "idempotencyKey must be at most 128 characters"),
  prompt: z
    .string()
    .min(1, "prompt is required")
    .max(50000, "prompt exceeds maximum length"),
  completionTokensEstimate: z.number().int().min(1).max(32768).default(256),
  weights: ParetoWeightsSchema.optional(),
  maxCostMicros: z.number().int().min(1).optional(),
  degradedMode: z.boolean().default(false),
  cooledDownModels: z.array(z.string().min(1).max(128)).max(32).default([]),
  // Accepted for backwards-compatibility in payloads but strictly ignored by server latency measurement
  clientReportedLatencyMs: z.number().nonnegative().optional(),
  notes: z.string().max(1000).optional(),
  metadata: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
});

export type RoutingRequestInput = z.infer<typeof RoutingRequestSchema>;

export const TracePatchSchema = z
  .object({
    teamId: z.string().min(1).max(128).optional(),
    id: z.string().min(1).max(128).optional(),
    expectedVersion: z.number().int().min(1),
    status: AiTraceStatusSchema.optional(),
    notes: z.string().max(1000).optional(),
    tokenQuota: z.number().int().min(1000).max(100_000_000).optional(),
  })
  .refine(
    (data) =>
      (data.id !== undefined &&
        (data.status !== undefined || data.notes !== undefined)) ||
      data.tokenQuota !== undefined,
    {
      message:
        "Must provide either trace id with status/notes or tokenQuota update",
    },
  );

export type TracePatchInput = z.infer<typeof TracePatchSchema>;

export const TraceDeleteSchema = z.object({
  teamId: z.string().min(1).max(128).optional(),
  id: z.string().min(1, "id is required").max(128),
  expectedVersion: z.number().int().min(1).optional(),
});

export type TraceDeleteInput = z.infer<typeof TraceDeleteSchema>;

export const TraceListQuerySchema = z.object({
  teamId: z.string().min(1).max(128).optional(),
  status: AiTraceStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeDeleted: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
  stream: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((v) => v === "true" || v === "1"),
});

export type TraceListQueryInput = z.infer<typeof TraceListQuerySchema>;
