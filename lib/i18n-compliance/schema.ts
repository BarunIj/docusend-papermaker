import { z } from "zod";

export const TextDirectionSchema = z.enum(["LTR", "RTL"]);

export const BundleStatusSchema = z.enum([
  "PUBLISHED",
  "DRAFT",
  "ARCHIVED",
  "DEGRADED",
]);

export const LocaleSchema = z
  .string()
  .trim()
  .min(2, "Locale must be at least 2 characters.")
  .max(35, "Locale must be at most 35 characters.")
  .regex(
    /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/,
    "Locale must be a valid BCP 47 tag (e.g. en-US, ar, he-IL, fa-IR, ur-PK).",
  );

export const RegionCodeSchema = z
  .string()
  .trim()
  .min(2, "Region code must be at least 2 characters.")
  .max(16, "Region code must be at most 16 characters.")
  .regex(/^[a-zA-Z0-9_-]+$/, "Region code contains invalid characters.")
  .transform((value) => value.toUpperCase());

export const IdempotencyKeySchema = z
  .string()
  .trim()
  .min(1, "idempotencyKey is required.")
  .max(128, "idempotencyKey must be at most 128 characters.");

export const CreateI18nBundleSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  idempotencyKey: IdempotencyKeySchema,
  locale: LocaleSchema,
  direction: TextDirectionSchema.optional(),
  regionCode: RegionCodeSchema.optional().default("GLOBAL"),
  gzipSizeBytes: z
    .number()
    .int()
    .nonnegative("gzipSizeBytes must be a non-negative integer.")
    .max(50 * 1024 * 1024, "gzipSizeBytes exceeds hard limit.")
    .optional(),
  status: BundleStatusSchema.optional().default("PUBLISHED"),
  payloadJson: z
    .record(z.string(), z.unknown())
    .refine(
      (obj) => Object.keys(obj).length > 0,
      "payloadJson must be a non-empty JSON object.",
    ),
});

export const UpdateI18nBundleSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required."),
    id: z.string().trim().min(1, "id is required."),
    expectedVersion: z
      .number()
      .int()
      .positive("expectedVersion must be a positive integer."),
    status: BundleStatusSchema.optional(),
    direction: TextDirectionSchema.optional(),
    regionCode: RegionCodeSchema.optional(),
    gzipSizeBytes: z
      .number()
      .int()
      .nonnegative("gzipSizeBytes must be a non-negative integer.")
      .max(50 * 1024 * 1024, "gzipSizeBytes exceeds hard limit.")
      .optional(),
    payloadJson: z
      .record(z.string(), z.unknown())
      .refine(
        (obj) => Object.keys(obj).length > 0,
        "payloadJson must be a non-empty JSON object.",
      )
      .optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.direction !== undefined ||
      data.regionCode !== undefined ||
      data.gzipSizeBytes !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const DeleteI18nBundleSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  id: z.string().trim().min(1, "id is required."),
  expectedVersion: z
    .number()
    .int()
    .positive("expectedVersion must be a positive integer.")
    .optional(),
});

export const ListI18nBundlesQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required."),
  locale: LocaleSchema.optional(),
  status: BundleStatusSchema.optional(),
  regionCode: RegionCodeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

export type CreateI18nBundleRequest = z.infer<typeof CreateI18nBundleSchema>;
export type UpdateI18nBundleRequest = z.infer<typeof UpdateI18nBundleSchema>;
export type DeleteI18nBundleRequest = z.infer<typeof DeleteI18nBundleSchema>;
export type ListI18nBundlesQuery = z.infer<typeof ListI18nBundlesQuerySchema>;
