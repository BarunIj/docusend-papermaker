import { z } from "zod";
import { DEPLOYMENT_STATUSES } from "./types";

export const deploymentStatusSchema = z.enum(DEPLOYMENT_STATUSES);

const sha256HexSchema = z
  .string()
  .trim()
  .regex(
    /^[a-f0-9]{64}$/i,
    "bundleSha256 must be a 64-character hex SHA-256 digest",
  );

const jsonObjectSchema = z.record(z.string(), z.unknown());

export const createDeploymentReleaseSchema = z.object({
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128, "idempotencyKey must be at most 128 characters"),
  releaseTag: z
    .string()
    .trim()
    .min(1, "releaseTag is required")
    .max(128, "releaseTag must be at most 128 characters"),
  chartVersion: z
    .string()
    .trim()
    .min(1, "chartVersion is required")
    .max(64, "chartVersion must be at most 64 characters"),
  airGapped: z.boolean().optional().default(true),
  bootLatencySec: z
    .number()
    .int("bootLatencySec must be an integer")
    .min(0, "bootLatencySec cannot be negative")
    .max(86400, "bootLatencySec exceeds maximum allowed value")
    .optional()
    .default(42),
  bundleSha256: sha256HexSchema.optional(),
  status: deploymentStatusSchema.optional().default("RECONCILED"),
  payloadJson: jsonObjectSchema.optional().default({}),
});

export const updateDeploymentReleaseSchema = z
  .object({
    id: z.string().trim().min(1, "id is required"),
    expectedVersion: z
      .number()
      .int("expectedVersion must be an integer")
      .min(1, "expectedVersion must be at least 1"),
    status: deploymentStatusSchema.optional(),
    bootLatencySec: z
      .number()
      .int("bootLatencySec must be an integer")
      .min(0, "bootLatencySec cannot be negative")
      .max(86400, "bootLatencySec exceeds maximum allowed value")
      .optional(),
    airGapped: z.boolean().optional(),
    payloadJson: jsonObjectSchema.optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.bootLatencySec !== undefined ||
      data.airGapped !== undefined ||
      data.payloadJson !== undefined,
    { message: "At least one mutable field must be provided for update." },
  );

export const listDeploymentReleasesQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required"),
  releaseTag: z.string().trim().min(1).max(128).optional(),
  status: deploymentStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const deleteDeploymentReleaseSchema = z.object({
  id: z.string().trim().min(1, "id is required"),
  teamId: z.string().trim().min(1, "teamId is required").optional(),
});

export type CreateDeploymentReleaseSchemaInput = z.input<
  typeof createDeploymentReleaseSchema
>;
export type UpdateDeploymentReleaseSchemaInput = z.input<
  typeof updateDeploymentReleaseSchema
>;
