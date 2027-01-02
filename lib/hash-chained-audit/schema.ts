import { z } from "zod";

import { HASH_CHAINED_AUDIT_STATUSES } from "./types";

export const hashChainedAuditStatusSchema = z.enum(HASH_CHAINED_AUDIT_STATUSES);

const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, "Identifier is required.")
  .max(128, "Identifier must be 128 characters or fewer.");

export const createHashChainedAuditSchema = z.object({
  teamId: nonEmptyIdSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(128, "idempotencyKey must be 128 characters or fewer."),
  dataroomId: nonEmptyIdSchema,
  payloadJson: z
    .record(z.string(), z.unknown())
    .refine(
      (obj) => Object.keys(obj).length > 0,
      "payloadJson must be a non-empty JSON object.",
    ),
  status: hashChainedAuditStatusSchema.optional(),
});

export const updateHashChainedAuditStatusSchema = z.object({
  id: nonEmptyIdSchema,
  teamId: nonEmptyIdSchema,
  version: z
    .number()
    .int("version must be an integer.")
    .min(1, "version must be at least 1."),
  status: hashChainedAuditStatusSchema,
});

export const deleteHashChainedAuditSchema = z.object({
  id: nonEmptyIdSchema,
  teamId: nonEmptyIdSchema,
});

export const listHashChainedAuditQuerySchema = z.object({
  teamId: nonEmptyIdSchema,
  dataroomId: nonEmptyIdSchema.optional(),
  status: hashChainedAuditStatusSchema.optional(),
  export: z
    .enum(["true", "false", "1", "0"])
    .optional()
    .transform((val) => val === "true" || val === "1"),
  limit: z
    .string()
    .optional()
    .transform((val) => {
      if (!val) return 100;
      const parsed = Number.parseInt(val, 10);
      if (!Number.isFinite(parsed) || parsed < 1) return 100;
      return Math.min(parsed, 500);
    }),
});

export type CreateHashChainedAuditBody = z.infer<
  typeof createHashChainedAuditSchema
>;
export type UpdateHashChainedAuditStatusBody = z.infer<
  typeof updateHashChainedAuditStatusSchema
>;
export type DeleteHashChainedAuditBody = z.infer<
  typeof deleteHashChainedAuditSchema
>;
export type ListHashChainedAuditQuery = z.infer<
  typeof listHashChainedAuditQuerySchema
>;
