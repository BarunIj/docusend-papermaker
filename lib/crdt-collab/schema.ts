import { z } from "zod";

export const crdtSnapshotStatusSchema = z.enum([
  "SYNCED",
  "MERGING",
  "CONFLICT",
  "DEGRADED",
]);

export const stateVectorHexSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-fA-F]{2,4096}$/, "stateVectorHex must be a valid hex string.")
  .refine(
    (value) => value.length % 2 === 0,
    "stateVectorHex must have an even number of hexadecimal characters.",
  )
  .transform((value) => value.toLowerCase());

export const presenceCursorSchema = z.object({
  userId: z.string().trim().min(1).max(128),
  displayName: z.string().trim().min(1).max(120).optional(),
  color: z.string().trim().min(3).max(32).optional(),
  anchor: z.number().int().min(0),
  head: z.number().int().min(0),
  updatedAt: z.string().trim().min(1).max(64),
});

export const createCrdtSnapshotSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(128),
  documentId: z.string().trim().min(1, "documentId is required.").max(128),
  roomId: z.string().trim().min(1, "roomId is required.").max(128),
  stateVectorHex: stateVectorHexSchema,
  activeEditors: z.number().int().min(0).max(10_000).default(1),
  propagationMs: z.number().int().min(0).max(600_000).default(12),
  status: crdtSnapshotStatusSchema.default("SYNCED"),
  payloadJson: z.record(z.unknown()).default({}),
});

export const mergeCrdtSnapshotSchema = z
  .object({
    id: z.string().trim().min(1, "id is required.").max(128),
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer."),
    incomingStateVectorHex: stateVectorHexSchema.optional(),
    activeEditors: z.number().int().min(0).max(10_000).optional(),
    propagationMs: z.number().int().min(0).max(600_000).optional(),
    status: crdtSnapshotStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.incomingStateVectorHex !== undefined ||
      data.activeEditors !== undefined ||
      data.propagationMs !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one updatable field must be provided for merge.",
    },
  );

export const deleteCrdtSnapshotSchema = z.object({
  id: z.string().trim().min(1, "id is required.").max(128),
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
});

export const listCrdtSnapshotsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  roomId: z.string().trim().min(1).max(128).optional(),
  status: crdtSnapshotStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export type CreateCrdtSnapshotDto = z.infer<typeof createCrdtSnapshotSchema>;
export type MergeCrdtSnapshotDto = z.infer<typeof mergeCrdtSnapshotSchema>;
export type DeleteCrdtSnapshotDto = z.infer<typeof deleteCrdtSnapshotSchema>;
export type ListCrdtSnapshotsQueryDto = z.infer<
  typeof listCrdtSnapshotsQuerySchema
>;
