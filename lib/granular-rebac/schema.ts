import { z } from "zod";

import {
  REBAC_PERMISSION_ALL_MASK,
  REBAC_POLICY_STATUSES,
  REBAC_RELATIONS,
  REBAC_RESOURCE_TYPES,
} from "./types";

const safeIdentifierSchema = z
  .string()
  .trim()
  .min(1, "Identifier must not be empty")
  .max(128, "Identifier must be at most 128 characters");

export const granularRebacPayloadSchema = z
  .object({
    parentFolderId: safeIdentifierSchema.nullable().optional(),
    inheritFromParent: z.boolean().optional(),
    denyMask: z.number().int().min(0).max(REBAC_PERMISSION_ALL_MASK).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    conditions: z.record(z.string(), z.unknown()).optional(),
    notes: z.string().max(1000).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const createGranularRebacSchema = z
  .object({
    teamId: safeIdentifierSchema,
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "idempotencyKey must be at least 8 characters")
      .max(128, "idempotencyKey must be at most 128 characters"),
    resourceType: z.enum(REBAC_RESOURCE_TYPES),
    resourceId: safeIdentifierSchema,
    principalId: safeIdentifierSchema,
    relation: z.enum(REBAC_RELATIONS),
    permissionMask: z
      .number()
      .int()
      .min(0)
      .max(REBAC_PERMISSION_ALL_MASK)
      .optional(),
    status: z.enum(REBAC_POLICY_STATUSES).optional(),
    payloadJson: granularRebacPayloadSchema.optional(),
  })
  .strict();

export const updateGranularRebacSchema = z
  .object({
    teamId: safeIdentifierSchema,
    id: safeIdentifierSchema,
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer"),
    relation: z.enum(REBAC_RELATIONS).optional(),
    permissionMask: z
      .number()
      .int()
      .min(0)
      .max(REBAC_PERMISSION_ALL_MASK)
      .optional(),
    status: z.enum(REBAC_POLICY_STATUSES).optional(),
    payloadJson: granularRebacPayloadSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.relation !== undefined ||
      data.permissionMask !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one updatable field (relation, permissionMask, status, payloadJson) must be provided.",
    },
  );

const booleanQuerySchema = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .transform((value) => value === true || value === "true" || value === "1");

export const listGranularRebacQuerySchema = z
  .object({
    teamId: safeIdentifierSchema,
    id: safeIdentifierSchema.optional(),
    resourceType: z.enum(REBAC_RESOURCE_TYPES).optional(),
    resourceId: safeIdentifierSchema.optional(),
    principalId: safeIdentifierSchema.optional(),
    status: z.enum(REBAC_POLICY_STATUSES).optional(),
    evaluate: booleanQuerySchema.optional(),
    parentFolderId: safeIdentifierSchema.optional(),
    requiredMask: z.coerce
      .number()
      .int()
      .min(0)
      .max(REBAC_PERMISSION_ALL_MASK)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    stream: booleanQuerySchema.optional(),
  })
  .strict();

export const deleteGranularRebacSchema = z
  .object({
    teamId: safeIdentifierSchema,
    id: safeIdentifierSchema,
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer")
      .optional(),
  })
  .strict();

export type CreateGranularRebacInput = z.infer<
  typeof createGranularRebacSchema
>;
export type UpdateGranularRebacInput = z.infer<
  typeof updateGranularRebacSchema
>;
export type ListGranularRebacQuery = z.infer<
  typeof listGranularRebacQuerySchema
>;
export type DeleteGranularRebacInput = z.infer<
  typeof deleteGranularRebacSchema
>;
