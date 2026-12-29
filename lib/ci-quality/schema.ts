import { z } from "zod";

export const ciQualityStatusSchema = z.enum(["PASSED", "FAILED"]);

export const idorFuzzMatrixEntrySchema = z.object({
  endpoint: z.string().trim().min(1).max(256),
  vector: z.string().trim().min(1).max(256),
  blocked: z.boolean(),
  httpStatus: z.number().int().min(100).max(599),
});

export const contractCheckEntrySchema = z.object({
  name: z.string().trim().min(1).max(160),
  passed: z.boolean(),
  details: z.string().trim().max(512).optional(),
});

export const ciQualityGateThresholdsSchema = z.object({
  minIdorFuzzScore: z.number().min(0).max(100).optional(),
  maxP95LatencyMs: z.number().int().min(1).max(60_000).optional(),
  maxFailCount: z.number().int().min(0).max(10_000).optional(),
});

export const createCiQualitySnapshotSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  suiteName: z.string().trim().min(1, "suiteName is required").max(160),
  passCount: z.number().int().min(0).max(1_000_000),
  failCount: z.number().int().min(0).max(1_000_000),
  idorFuzzScore: z.number().min(0).max(100).optional(),
  p95LatencyMs: z.number().int().min(0).max(300_000),
  commitSha: z.string().trim().min(4).max(64).optional(),
  branch: z.string().trim().min(1).max(128).optional(),
  environment: z.string().trim().min(1).max(64).optional(),
  idorMatrix: z.array(idorFuzzMatrixEntrySchema).max(500).optional(),
  contractChecks: z.array(contractCheckEntrySchema).max(500).optional(),
  thresholds: ciQualityGateThresholdsSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateCiQualitySnapshotSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    id: z.string().trim().min(1, "id is required").max(128),
    expectedVersion: z.number().int().min(1),
    suiteName: z.string().trim().min(1).max(160).optional(),
    passCount: z.number().int().min(0).max(1_000_000).optional(),
    failCount: z.number().int().min(0).max(1_000_000).optional(),
    idorFuzzScore: z.number().min(0).max(100).optional(),
    p95LatencyMs: z.number().int().min(0).max(300_000).optional(),
    commitSha: z.string().trim().min(4).max(64).optional(),
    branch: z.string().trim().min(1).max(128).optional(),
    environment: z.string().trim().min(1).max(64).optional(),
    idorMatrix: z.array(idorFuzzMatrixEntrySchema).max(500).optional(),
    contractChecks: z.array(contractCheckEntrySchema).max(500).optional(),
    thresholds: ciQualityGateThresholdsSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (val) =>
      val.suiteName !== undefined ||
      val.passCount !== undefined ||
      val.failCount !== undefined ||
      val.idorFuzzScore !== undefined ||
      val.p95LatencyMs !== undefined ||
      val.commitSha !== undefined ||
      val.branch !== undefined ||
      val.environment !== undefined ||
      val.idorMatrix !== undefined ||
      val.contractChecks !== undefined ||
      val.thresholds !== undefined ||
      val.metadata !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const deleteCiQualitySnapshotSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z.number().int().min(1).optional(),
});

export const listCiQualitySnapshotsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1).max(128).optional(),
  suiteName: z.string().trim().min(1).max(160).optional(),
  status: ciQualityStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
