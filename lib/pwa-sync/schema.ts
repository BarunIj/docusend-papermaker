import { z } from "zod";
import { PWA_SYNC_STATUSES } from "./types";

export const pwaSyncStatusSchema = z.enum(PWA_SYNC_STATUSES);

export const teamIdSchema = z
  .string()
  .trim()
  .min(1, "teamId is required")
  .max(128, "teamId must be at most 128 characters");

export const createMobileSyncCursorSchema = z.object({
  teamId: teamIdSchema,
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128, "idempotencyKey must be at most 128 characters"),
  deviceId: z
    .string()
    .trim()
    .min(1, "deviceId is required")
    .max(128, "deviceId must be at most 128 characters"),
  cursorToken: z
    .string()
    .trim()
    .min(1, "cursorToken is required")
    .max(512, "cursorToken must be at most 512 characters"),
  pendingMutations: z.number().int().min(0).max(100_000).default(0),
  pushSubscribed: z.boolean().default(false),
  lighthouseScore: z.number().int().min(0).max(100).default(97),
  status: pwaSyncStatusSchema.optional(),
  payloadJson: z.record(z.string(), z.unknown()).default({}),
});

export const updateMobileSyncCursorSchema = z.object({
  id: z.string().trim().min(1, "id is required").max(128),
  teamId: teamIdSchema,
  expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1"),
  status: pwaSyncStatusSchema.optional(),
  cursorToken: z.string().trim().min(1).max(512).optional(),
  pendingMutations: z.number().int().min(0).max(100_000).optional(),
  pushSubscribed: z.boolean().optional(),
  lighthouseScore: z.number().int().min(0).max(100).optional(),
  payloadJson: z.record(z.string(), z.unknown()).optional(),
});

export const deleteMobileSyncCursorSchema = z.object({
  id: z.string().trim().min(1, "id is required").max(128),
  teamId: teamIdSchema,
});

export const listMobileSyncCursorsQuerySchema = z.object({
  teamId: teamIdSchema,
  deviceId: z.string().trim().min(1).max(128).optional(),
  status: pwaSyncStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export type CreateMobileSyncCursorSchemaInput = z.input<
  typeof createMobileSyncCursorSchema
>;
export type UpdateMobileSyncCursorSchemaInput = z.input<
  typeof updateMobileSyncCursorSchema
>;
export type DeleteMobileSyncCursorSchemaInput = z.input<
  typeof deleteMobileSyncCursorSchema
>;
export type ListMobileSyncCursorsQuerySchemaInput = z.input<
  typeof listMobileSyncCursorsQuerySchema
>;
