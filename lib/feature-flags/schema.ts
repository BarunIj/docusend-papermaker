import { z } from "zod";

export const experimentAssignmentStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "ROLLED_OUT",
  "DEGRADED",
]);

const keyPattern = /^[a-zA-Z0-9._:-]+$/;

export const createAssignmentRequestSchema = z.object({
  teamId: z.string().trim().min(1).max(128).optional(),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  flagKey: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(keyPattern, "flagKey must contain only alphanumeric, ., _, :, -"),
  subjectKey: z.string().trim().min(1).max(256),
  rolloutPct: z.number().int().min(0).max(100).default(50),
  treatmentVariant: z.string().trim().min(1).max(64).default("treatment"),
  controlVariant: z.string().trim().min(1).max(64).default("control"),
  status: experimentAssignmentStatusSchema.default("ACTIVE"),
  payloadJson: z.record(z.string(), z.unknown()).default({}),
});

export const updateAssignmentRequestSchema = z
  .object({
    teamId: z.string().trim().min(1).max(128).optional(),
    id: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().min(1),
    rolloutPct: z.number().int().min(0).max(100).optional(),
    variant: z.string().trim().min(1).max(64).optional(),
    treatmentVariant: z.string().trim().min(1).max(64).optional(),
    controlVariant: z.string().trim().min(1).max(64).optional(),
    status: experimentAssignmentStatusSchema.optional(),
    payloadJson: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.rolloutPct !== undefined ||
      data.variant !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one mutable field (rolloutPct, variant, status, payloadJson) must be provided.",
    },
  );

export const listAssignmentsQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  flagKey: z.string().trim().min(1).max(128).optional(),
  subjectKey: z.string().trim().min(1).max(256).optional(),
  status: experimentAssignmentStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const deleteAssignmentRequestSchema = z.object({
  teamId: z.string().trim().min(1).max(128).optional(),
  id: z.string().trim().min(1).max(128),
});

export type CreateAssignmentRequest = z.infer<
  typeof createAssignmentRequestSchema
>;
export type UpdateAssignmentRequest = z.infer<
  typeof updateAssignmentRequestSchema
>;
export type ListAssignmentsQuery = z.infer<typeof listAssignmentsQuerySchema>;
export type DeleteAssignmentRequest = z.infer<
  typeof deleteAssignmentRequestSchema
>;
