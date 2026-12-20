import { z } from "zod";
import { ASSET_KINDS, MAX_ASSET_SIZE_BYTES, PREVIEW_STATUSES } from "./types";

export const assetKindSchema = z.enum(ASSET_KINDS);
export const previewStatusSchema = z.enum(PREVIEW_STATUSES);

const nonEmptyId = z
  .string()
  .trim()
  .min(1, "Value must be non-empty.")
  .max(128, "Value exceeds maximum length of 128 characters.");

export const listPreviewsQuerySchema = z.object({
  teamId: nonEmptyId,
  assetId: nonEmptyId.optional(),
  status: previewStatusSchema.optional(),
  assetKind: assetKindSchema.optional(),
});

export const createPreviewSchema = z.object({
  teamId: nonEmptyId,
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(128, "idempotencyKey exceeds maximum length of 128 characters."),
  assetId: nonEmptyId,
  assetKind: assetKindSchema,
  sizeBytes: z
    .number()
    .int("sizeBytes must be an integer.")
    .nonnegative("sizeBytes cannot be negative.")
    .max(
      MAX_ASSET_SIZE_BYTES,
      `sizeBytes exceeds maximum supported preview size (${MAX_ASSET_SIZE_BYTES} bytes).`,
    ),
  readOnlyWatermark: z
    .literal(true, {
      errorMap: () => ({
        message: "readOnlyWatermark must remain true for sandboxed previews.",
      }),
    })
    .optional()
    .default(true),
  payloadJson: z.record(z.unknown()).optional().default({}),
});

export const updatePreviewStatusSchema = z.object({
  teamId: nonEmptyId,
  id: nonEmptyId,
  status: previewStatusSchema,
  expectedVersion: z
    .number()
    .int("expectedVersion must be an integer.")
    .positive("expectedVersion must be at least 1."),
  payloadJson: z.record(z.unknown()).optional(),
});

export const deletePreviewSchema = z.object({
  teamId: nonEmptyId,
  id: nonEmptyId,
});

export type CreatePreviewRequest = z.infer<typeof createPreviewSchema>;
export type UpdatePreviewStatusRequest = z.infer<
  typeof updatePreviewStatusSchema
>;
export type DeletePreviewRequest = z.infer<typeof deletePreviewSchema>;
export type ListPreviewsQuery = z.infer<typeof listPreviewsQuerySchema>;
