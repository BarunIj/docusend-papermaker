import { z } from "zod";

export const BuyerIntentStatusSchema = z.enum([
  "HIGH_CONVICTION",
  "SKIMMING",
  "BOT_FILTERED",
  "DEGRADED",
]);

export const CreateBuyerIntentSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(255),
  viewerSessionId: z
    .string()
    .trim()
    .min(1, "viewerSessionId is required")
    .max(255),
  rawDwellMs: z.number().finite().int().min(0).max(86_400_000),
  pageWordCount: z.number().finite().int().min(1).max(200_000),
  dropOffPage: z
    .number()
    .finite()
    .int()
    .min(1)
    .max(10_000)
    .nullable()
    .optional(),
  totalPages: z.number().finite().int().min(1).max(10_000).default(1),
  scrollDepthPct: z.number().finite().min(0).max(100).default(100),
  userAgent: z.string().max(1024).optional(),
  isHeadless: z.boolean().default(false),
  webdriverDetected: z.boolean().default(false),
  pagesPerSecond: z.number().finite().min(0).max(10_000).default(0),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const UpdateBuyerIntentSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z.number().finite().int().min(1),
  status: BuyerIntentStatusSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const DeleteBuyerIntentSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export const ListBuyerIntentQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  viewerSessionId: z.string().trim().min(1).max(255).optional(),
  status: BuyerIntentStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type CreateBuyerIntentSchemaInput = z.infer<
  typeof CreateBuyerIntentSchema
>;
export type UpdateBuyerIntentSchemaInput = z.infer<
  typeof UpdateBuyerIntentSchema
>;
export type DeleteBuyerIntentSchemaInput = z.infer<
  typeof DeleteBuyerIntentSchema
>;
export type ListBuyerIntentQuerySchemaInput = z.infer<
  typeof ListBuyerIntentQuerySchema
>;
