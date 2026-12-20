import { z } from "zod";

export const authzedIncidentStatusSchema = z.enum([
  "VERIFIED",
  "ISOLATION_VIOLATION",
  "MITIGATED",
  "QUARANTINED",
  "RESOLVED",
]);

export const isolationDecisionSchema = z.enum(["ALLOW", "DENY", "QUARANTINE"]);

export const zedTokenSchema = z
  .string()
  .trim()
  .min(4, "zedToken must be at least 4 characters")
  .max(256, "zedToken must be at most 256 characters")
  .regex(/^[A-Za-z0-9._:=/-]+$/, "zedToken contains invalid characters");

const identifierSchema = z
  .string()
  .trim()
  .min(1, "Identifier is required")
  .max(128, "Identifier must be at most 128 characters");

export const createAuthzedIncidentSchema = z.object({
  teamId: identifierSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(4, "idempotencyKey must be at least 4 characters")
    .max(128, "idempotencyKey must be at most 128 characters"),
  zedToken: zedTokenSchema,
  minZedToken: zedTokenSchema.optional(),
  objectType: z
    .string()
    .trim()
    .min(1, "objectType is required")
    .max(64, "objectType must be at most 64 characters")
    .regex(
      /^[a-z][a-z0-9_/-]*$/,
      "objectType must be a lowercase SpiceDB namespace/type",
    ),
  objectId: identifierSchema,
  subjectId: identifierSchema,
  relation: z
    .string()
    .trim()
    .min(1, "relation is required")
    .max(64, "relation must be at most 64 characters")
    .regex(
      /^[a-z][a-z0-9_]*$/,
      "relation must be a lowercase snake_case permission or relation",
    ),
  isolationDecision: isolationDecisionSchema.optional(),
  status: authzedIncidentStatusSchema.optional(),
  payloadJson: z.record(z.unknown()).optional().default({}),
});

export const replayOutboxActionSchema = z.object({
  action: z.literal("replay_outbox"),
  teamId: identifierSchema,
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export const updateAuthzedIncidentSchema = z
  .object({
    id: identifierSchema,
    teamId: identifierSchema,
    expectedVersion: z.coerce
      .number()
      .int("expectedVersion must be an integer")
      .min(1, "expectedVersion must be >= 1"),
    zedToken: zedTokenSchema.optional(),
    minZedToken: zedTokenSchema.optional(),
    isolationDecision: isolationDecisionSchema.optional(),
    status: authzedIncidentStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.zedToken !== undefined ||
      data.isolationDecision !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one mutable field (zedToken, isolationDecision, status, payloadJson) must be provided",
    },
  );

export const listAuthzedIncidentsQuerySchema = z.object({
  teamId: identifierSchema,
  status: authzedIncidentStatusSchema.optional(),
  objectType: z.string().trim().min(1).max(64).optional(),
  subjectId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(25),
  cursor: z.string().trim().min(1).max(128).optional(),
  stream: z.enum(["sse", "json"]).optional(),
});

export const deleteAuthzedIncidentSchema = z.object({
  id: identifierSchema,
  teamId: identifierSchema,
});

export type CreateAuthzedIncidentPayload = z.infer<
  typeof createAuthzedIncidentSchema
>;
export type ReplayOutboxActionPayload = z.infer<
  typeof replayOutboxActionSchema
>;
export type UpdateAuthzedIncidentPayload = z.infer<
  typeof updateAuthzedIncidentSchema
>;
export type ListAuthzedIncidentsQueryPayload = z.infer<
  typeof listAuthzedIncidentsQuerySchema
>;
export type DeleteAuthzedIncidentPayload = z.infer<
  typeof deleteAuthzedIncidentSchema
>;
