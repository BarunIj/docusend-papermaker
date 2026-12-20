import { z } from "zod";
import { CLEANROOM_STREAM_CODECS, CLEANROOM_STREAM_STATUSES } from "./types";

export const cleanroomStreamStatusSchema = z.enum(CLEANROOM_STREAM_STATUSES);

export const cleanroomStreamCodecSchema = z.enum(CLEANROOM_STREAM_CODECS);

export const createCleanroomStreamSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  dataroomId: z.string().trim().min(1, "dataroomId is required").max(128),
  codec: cleanroomStreamCodecSchema.optional().default("AV1"),
  frameLatencyMs: z.number().int().min(1).max(10_000).optional().default(45),
  zeroClientCache: z.boolean().optional().default(true),
  bandwidthKbps: z
    .number()
    .int()
    .min(64)
    .max(1_000_000)
    .optional()
    .default(8_000),
  tileSizePx: z.number().int().min(64).max(1024).optional().default(256),
  notes: z.string().trim().max(500).optional(),
});

export const updateCleanroomStreamSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1"),
  status: cleanroomStreamStatusSchema.optional(),
  codec: cleanroomStreamCodecSchema.optional(),
  frameLatencyMs: z.number().int().min(1).max(10_000).optional(),
  bandwidthKbps: z.number().int().min(64).max(1_000_000).optional(),
  notes: z.string().trim().max(500).optional(),
});

export const deleteCleanroomStreamSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export const listCleanroomStreamsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  dataroomId: z.string().trim().min(1).max(128).optional(),
});
