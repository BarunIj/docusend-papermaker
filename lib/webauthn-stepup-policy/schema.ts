import { z } from "zod";

import { POLICY_STATUSES } from "./types";

const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const policyStatusSchema = z.enum(POLICY_STATUSES);

export const ssoDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "ssoDomain must be at least 3 characters.")
  .max(253, "ssoDomain must not exceed 253 characters.")
  .regex(domainRegex, "ssoDomain must be a valid DNS domain (e.g. acme.com).");

export const createWebauthnStepupPolicySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(128),
  folderId: z.string().trim().min(1, "folderId is required.").max(128),
  requireFido2: z.boolean().optional().default(true),
  ssoDomain: ssoDomainSchema,
  verifyLatencyMs: z
    .number()
    .int("verifyLatencyMs must be an integer.")
    .min(1, "verifyLatencyMs must be positive.")
    .max(60_000, "verifyLatencyMs must not exceed 60000ms.")
    .optional()
    .default(450),
  status: policyStatusSchema.optional().default("ENFORCED"),
  payloadJson: z.record(z.string(), z.unknown()).optional().default({}),
});

export const updateWebauthnStepupPolicySchema = z
  .object({
    id: z.string().trim().min(1, "id is required.").max(128),
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    expectedVersion: z
      .number()
      .int("expectedVersion must be an integer.")
      .min(1, "expectedVersion must be >= 1."),
    folderId: z.string().trim().min(1).max(128).optional(),
    requireFido2: z.boolean().optional(),
    ssoDomain: ssoDomainSchema.optional(),
    verifyLatencyMs: z.number().int().min(1).max(60_000).optional(),
    status: policyStatusSchema.optional(),
    payloadJson: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.folderId !== undefined ||
      data.requireFido2 !== undefined ||
      data.ssoDomain !== undefined ||
      data.verifyLatencyMs !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one mutable field must be provided for update.",
    },
  );

export const deleteWebauthnStepupPolicySchema = z.object({
  id: z.string().trim().min(1, "id is required.").max(128),
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
});

export const listWebauthnStepupPolicyQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  folderId: z.string().trim().min(1).max(128).optional(),
  status: policyStatusSchema.optional(),
});

export type ValidatedCreateInput = z.infer<
  typeof createWebauthnStepupPolicySchema
>;
export type ValidatedUpdateInput = z.infer<
  typeof updateWebauthnStepupPolicySchema
>;
export type ValidatedDeleteInput = z.infer<
  typeof deleteWebauthnStepupPolicySchema
>;
