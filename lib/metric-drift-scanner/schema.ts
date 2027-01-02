import { z } from "zod";

export const MetricDriftStatusSchema = z.enum([
  "CONTRADICTION",
  "CONSISTENT",
  "REVIEWED",
  "DEGRADED",
]);

export const MetricCurrencySchema = z.enum([
  "USD",
  "EUR",
  "GBP",
  "INR",
  "CAD",
  "AUD",
  "JPY",
]);

export const MetricPeriodSchema = z.enum(["ANNUAL", "QUARTERLY", "MONTHLY"]);

const NonEmptyTrimmedString = (maxLength: number) =>
  z.string().trim().min(1).max(maxLength);

export const MetricObservationInputSchema = z.object({
  value: z
    .number()
    .finite()
    .refine((n) => Math.abs(n) <= 1e15, "Value exceeds supported magnitude."),
  currency: MetricCurrencySchema,
  period: MetricPeriodSchema,
  asOf: z.string().trim().min(1).max(64).optional(),
  excerpt: z.string().trim().max(1000).optional(),
});

export const CreateMetricDriftScanSchema = z.object({
  teamId: NonEmptyTrimmedString(128),
  idempotencyKey: NonEmptyTrimmedString(128),
  metricName: NonEmptyTrimmedString(200),
  sourceDocId: NonEmptyTrimmedString(128),
  comparisonDocId: NonEmptyTrimmedString(128),
  sourceObservation: MetricObservationInputSchema,
  comparisonObservation: MetricObservationInputSchema,
  notes: z.string().trim().max(2000).optional(),
});

export const UpdateMetricDriftScanSchema = z.object({
  teamId: NonEmptyTrimmedString(128),
  id: NonEmptyTrimmedString(128),
  expectedVersion: z.number().int().positive(),
  status: MetricDriftStatusSchema,
  notes: z.string().trim().max(2000).optional(),
});

export const ListMetricDriftScansQuerySchema = z.object({
  teamId: NonEmptyTrimmedString(128),
  metricName: z.string().trim().min(1).max(200).optional(),
  status: MetricDriftStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const DeleteMetricDriftScanSchema = z.object({
  teamId: NonEmptyTrimmedString(128),
  id: NonEmptyTrimmedString(128),
});
