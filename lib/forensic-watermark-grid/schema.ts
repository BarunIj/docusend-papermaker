import { z } from "zod";
import {
  MAX_GRID_DENSITY,
  MIN_GRID_DENSITY,
  WATERMARK_GRID_STATUSES,
} from "./types";

export const watermarkGridStatusSchema = z.enum(WATERMARK_GRID_STATUSES);

const nonEmptyIdSchema = z.string().trim().min(1).max(191);

export const createForensicWatermarkGridSchema = z.object({
  teamId: nonEmptyIdSchema,
  idempotencyKey: z.string().trim().min(1).max(191),
  documentId: nonEmptyIdSchema,
  viewerEmail: z.string().trim().email().max(320),
  viewerIp: z.string().trim().min(3).max(64),
  utcTimestamp: z.string().trim().datetime({ offset: true }).optional(),
  ambientLuminance: z.number().finite().min(0).max(1).optional(),
  requestedAlpha: z.number().finite().min(0).max(1).optional(),
  gridDensity: z
    .number()
    .int()
    .min(MIN_GRID_DENSITY)
    .max(MAX_GRID_DENSITY)
    .optional(),
  rotationDeg: z.number().finite().min(-90).max(90).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateForensicWatermarkGridSchema = z
  .object({
    teamId: nonEmptyIdSchema,
    id: nonEmptyIdSchema,
    expectedVersion: z.number().int().min(1),
    status: watermarkGridStatusSchema.optional(),
    ambientLuminance: z.number().finite().min(0).max(1).optional(),
    requestedAlpha: z.number().finite().min(0).max(1).optional(),
    gridDensity: z
      .number()
      .int()
      .min(MIN_GRID_DENSITY)
      .max(MAX_GRID_DENSITY)
      .optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (value) =>
      value.status !== undefined ||
      value.ambientLuminance !== undefined ||
      value.requestedAlpha !== undefined ||
      value.gridDensity !== undefined ||
      value.metadata !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const deleteForensicWatermarkGridSchema = z.object({
  teamId: nonEmptyIdSchema,
  id: nonEmptyIdSchema,
});

export const listForensicWatermarkGridsQuerySchema = z.object({
  teamId: nonEmptyIdSchema,
  documentId: nonEmptyIdSchema.optional(),
  status: watermarkGridStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export type CreateForensicWatermarkGridSchema = z.infer<
  typeof createForensicWatermarkGridSchema
>;
export type UpdateForensicWatermarkGridSchema = z.infer<
  typeof updateForensicWatermarkGridSchema
>;
export type DeleteForensicWatermarkGridSchema = z.infer<
  typeof deleteForensicWatermarkGridSchema
>;
export type ListForensicWatermarkGridsQuerySchema = z.infer<
  typeof listForensicWatermarkGridsQuerySchema
>;
