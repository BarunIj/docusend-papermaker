import { z } from "zod";

export const desktopSyncStatusSchema = z.enum([
  "SYNCED",
  "PENDING_RECONCILE",
  "CONFLICT",
  "DEGRADED",
]);

export const desktopDeltaOpTypeSchema = z.enum([
  "UPSERT",
  "DELETE",
  "RECONCILE",
  "CHECKPOINT",
]);

export const desktopDeltaOperationSchema = z.object({
  opId: z.string().trim().min(1).max(128),
  seq: z.number().int().nonnegative(),
  type: desktopDeltaOpTypeSchema,
  entityId: z.string().trim().min(1).max(256),
  encryptedBlobRef: z.string().trim().min(1).max(512).optional(),
  checksum: z.string().trim().min(1).max(128).optional(),
  clientTimestamp: z.string().datetime({ offset: true }).optional(),
});

export const createDesktopSyncSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
  deviceId: z.string().trim().min(1).max(128),
  lastSeq: z.number().int().nonnegative().default(0),
  pendingOps: z.array(desktopDeltaOperationSchema).max(500).default([]),
  airGappedMode: z.boolean().default(false),
  status: desktopSyncStatusSchema.optional(),
  payload: z.record(z.unknown()).default({}),
});

export const updateDesktopSyncSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  lastSeq: z.number().int().nonnegative().optional(),
  pendingOps: z.array(desktopDeltaOperationSchema).max(500).optional(),
  airGappedMode: z.boolean().optional(),
  status: desktopSyncStatusSchema.optional(),
  payload: z.record(z.unknown()).optional(),
});

export const deleteDesktopSyncSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export const listDesktopSyncQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  deviceId: z.string().trim().min(1).max(128).optional(),
  status: desktopSyncStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateDesktopSyncSchemaInput = z.infer<
  typeof createDesktopSyncSchema
>;
export type UpdateDesktopSyncSchemaInput = z.infer<
  typeof updateDesktopSyncSchema
>;
export type DeleteDesktopSyncSchemaInput = z.infer<
  typeof deleteDesktopSyncSchema
>;
export type ListDesktopSyncQueryInput = z.infer<
  typeof listDesktopSyncQuerySchema
>;
