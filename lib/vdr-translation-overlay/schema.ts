import { z } from "zod";
import { OVERLAY_STATUSES } from "./types";

export const overlayStatusSchema = z.enum(OVERLAY_STATUSES);

export const glossaryLockTermSchema = z.object({
  sourceTerm: z.string().trim().min(1, "sourceTerm is required").max(200),
  lockedTranslation: z
    .string()
    .trim()
    .min(1, "lockedTranslation is required")
    .max(400),
  caseSensitive: z.boolean().optional().default(false),
  category: z.string().trim().min(1).max(80).optional(),
});

export const glossaryLockConfigSchema = z.object({
  lockedTerms: z.array(glossaryLockTermSchema).max(500).default([]),
  jurisdiction: z.string().trim().min(2).max(64).optional(),
  enforceExactMatch: z.boolean().optional().default(true),
});

export const targetLocaleSchema = z
  .string()
  .trim()
  .min(2)
  .max(20)
  .regex(
    /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/,
    "targetLocale must be a valid BCP 47 locale tag (e.g., fr, de-DE, ja, es-ES)",
  );

export const createOverlayBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  documentId: z.string().trim().min(1, "documentId is required").max(128),
  targetLocale: targetLocaleSchema,
  sourceText: z.string().min(1, "sourceText is required").max(100_000),
  glossaryLock: glossaryLockConfigSchema,
  // Accepted on input for backward-compatible payloads, always forced to true server-side.
  unofficialBanner: z.boolean().optional(),
  notes: z.string().trim().max(2_000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateOverlayBodySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
  expectedVersion: z
    .number()
    .int()
    .positive("expectedVersion must be a positive integer"),
  status: overlayStatusSchema,
  glossaryLock: glossaryLockConfigSchema.optional(),
  sourceText: z.string().min(1).max(100_000).optional(),
  // Accepted on input, always forced to true server-side.
  unofficialBanner: z.boolean().optional(),
  notes: z.string().trim().max(2_000).optional(),
});

export const listOverlayQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  targetLocale: targetLocaleSchema.optional(),
  status: overlayStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const deleteOverlayQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export type CreateOverlayBody = z.infer<typeof createOverlayBodySchema>;
export type UpdateOverlayBody = z.infer<typeof updateOverlayBodySchema>;
export type ListOverlayQuery = z.infer<typeof listOverlayQuerySchema>;
export type DeleteOverlayQuery = z.infer<typeof deleteOverlayQuerySchema>;
