import { z } from "zod";

import { TelemetrySloError } from "./types";

export const traceSampleSchema = z
  .object({
    traceId: z.string().trim().min(1).max(128),
    latencyMs: z.number().int().min(0).max(300_000),
    isError: z.boolean(),
    units: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

export const createTelemetrySloSchema = z.object({
  serviceName: z.string().trim().min(1).max(128),
  windowMinutes: z.number().int().min(1).max(1440).default(60),
  sloTargetPct: z.number().min(50).max(99.999).default(99.9),
  headSampleRate: z.number().min(0).max(1).default(0.1),
  highLatencyThresholdMs: z.number().int().min(50).max(60_000).default(500),
  idempotencyKey: z.string().trim().min(4).max(128).optional(),
  traces: z.array(traceSampleSchema).min(1).max(1000),
  simulateProviderFailure: z.boolean().optional(),
});

export const patchTelemetrySloSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: z.enum(["HEALTHY", "BUDGET_WARNING", "SLO_BREACHED", "ARCHIVED"]),
  operatorNote: z.string().trim().max(1000).optional(),
});

export const listTelemetrySloQuerySchema = z.object({
  serviceName: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteTelemetrySloQuerySchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export function parseTelemetrySchema<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new TelemetrySloError(
      400,
      "VALIDATION_ERROR",
      "Invalid telemetry payload.",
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
