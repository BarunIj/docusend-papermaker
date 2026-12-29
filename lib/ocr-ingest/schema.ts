import { z } from "zod";
import {
  ATTACHMENT_SOURCE_TYPES,
  OCR_ENGINE_TIERS,
  OCR_JOB_STATUSES,
} from "./types";

export const ocrEngineTierSchema = z.enum(OCR_ENGINE_TIERS);

export const ocrJobStatusSchema = z.enum(OCR_JOB_STATUSES);

export const attachmentSourceTypeSchema = z.enum(ATTACHMENT_SOURCE_TYPES);

export const createOcrJobSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(4, "idempotencyKey must be at least 4 characters")
    .max(128),
  documentId: z.string().trim().min(1, "documentId is required").max(128),
  pageCount: z.number().int().min(1).max(2000).default(1),
  confidenceScore: z.number().min(0).max(1).optional(),
  preferredEngineTier: ocrEngineTierSchema.optional(),
  sourceType: attachmentSourceTypeSchema.default("DIRECT_UPLOAD"),
  filename: z.string().trim().min(1, "filename is required").max(255),
  mimeType: z.string().trim().min(1).max(128).default("application/pdf"),
  fileSizeBytes: z.number().int().min(1).max(524_288_000).default(1024),
  languageHints: z
    .array(z.string().trim().min(2).max(16))
    .max(10)
    .default(["en"]),
  hasHandwriting: z.boolean().default(false),
  hasComplexTables: z.boolean().default(false),
  isLowScanDpi: z.boolean().default(false),
  extractedTextPreview: z.string().max(4000).optional(),
  extractedBlocksCount: z.number().int().min(0).max(100_000).optional(),
});

export type ValidatedCreateOcrJobInput = z.infer<typeof createOcrJobSchema>;

export const updateOcrJobSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    id: z.string().trim().min(1, "id is required").max(128),
    expectedVersion: z.number().int().min(1),
    status: ocrJobStatusSchema.optional(),
    engineTier: ocrEngineTierSchema.optional(),
    confidenceScore: z.number().min(0).max(1).optional(),
    msPerPage: z.number().int().min(1).max(60_000).optional(),
    failureReason: z.string().trim().max(1000).optional(),
    extractedTextPreview: z.string().max(4000).optional(),
    extractedBlocksCount: z.number().int().min(0).max(100_000).optional(),
  })
  .refine(
    (value) =>
      value.status !== undefined ||
      value.engineTier !== undefined ||
      value.confidenceScore !== undefined ||
      value.msPerPage !== undefined ||
      value.failureReason !== undefined ||
      value.extractedTextPreview !== undefined ||
      value.extractedBlocksCount !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export type ValidatedUpdateOcrJobInput = z.infer<typeof updateOcrJobSchema>;

export const deleteOcrJobSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export type ValidatedDeleteOcrJobInput = z.infer<typeof deleteOcrJobSchema>;

export const listOcrJobsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  status: ocrJobStatusSchema.optional(),
  engineTier: ocrEngineTierSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});

export type ValidatedListOcrJobsQuery = z.infer<typeof listOcrJobsQuerySchema>;
