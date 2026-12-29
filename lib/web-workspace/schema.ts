import { z } from "zod";

export const webWorkspaceStatusSchema = z.enum([
  "ACTIVE",
  "STANDALONE",
  "DEGRADED",
  "ARCHIVED",
]);

export const jsonRecordSchema = z.record(z.string(), z.unknown());

export const createWebWorkspaceSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(256),
  userId: z.string().trim().min(1, "userId is required").max(128).optional(),
  prefsJson: jsonRecordSchema.default({}),
  onboardingDone: z.boolean().default(false),
  lcpMs: z.number().int().min(0).max(60_000).default(820),
  status: webWorkspaceStatusSchema.default("ACTIVE"),
  payloadJson: jsonRecordSchema.default({}),
});

export const updateWebWorkspaceSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    id: z.string().trim().min(1, "id is required").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer"),
    prefsJson: jsonRecordSchema.optional(),
    onboardingDone: z.boolean().optional(),
    lcpMs: z.number().int().min(0).max(60_000).optional(),
    status: webWorkspaceStatusSchema.optional(),
    payloadJson: jsonRecordSchema.optional(),
  })
  .refine(
    (value) =>
      value.prefsJson !== undefined ||
      value.onboardingDone !== undefined ||
      value.lcpMs !== undefined ||
      value.status !== undefined ||
      value.payloadJson !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const deleteWebWorkspaceSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export const listWebWorkspaceQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  userId: z.string().trim().min(1).max(128).optional(),
  status: webWorkspaceStatusSchema.optional(),
});

export type CreateWebWorkspaceBody = z.infer<typeof createWebWorkspaceSchema>;
export type UpdateWebWorkspaceBody = z.infer<typeof updateWebWorkspaceSchema>;
export type DeleteWebWorkspaceBody = z.infer<typeof deleteWebWorkspaceSchema>;
export type ListWebWorkspaceQuery = z.infer<typeof listWebWorkspaceQuerySchema>;
