import { z } from "zod";

import { MA_READINESS_STATUSES } from "./types";

export const maReadinessStatusSchema = z.enum(MA_READINESS_STATUSES);

const docNameSchema = z
  .string()
  .trim()
  .min(1, "Document name cannot be empty.")
  .max(200, "Document name must be at most 200 characters.");

export const createMaReadinessScoreSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(200),
  sectorTaxonomy: z
    .string()
    .trim()
    .min(1, "sectorTaxonomy is required.")
    .max(120),
  presentDocs: z.array(docNameSchema).max(500).default([]),
  requiredDocs: z.array(docNameSchema).min(1).max(500).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updateMaReadinessScoreSchema = z
  .object({
    id: z.string().trim().min(1, "id is required.").max(128),
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer."),
    status: maReadinessStatusSchema.optional(),
    sectorTaxonomy: z.string().trim().min(1).max(120).optional(),
    presentDocs: z.array(docNameSchema).max(500).optional(),
    requiredDocs: z.array(docNameSchema).min(1).max(500).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.presentDocs !== undefined ||
      data.requiredDocs !== undefined ||
      data.sectorTaxonomy !== undefined ||
      data.metadata !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const listMaReadinessScoresSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  sectorTaxonomy: z.string().trim().min(1).max(120).optional(),
  status: maReadinessStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const deleteMaReadinessScoreSchema = z.object({
  id: z.string().trim().min(1, "id is required.").max(128),
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
});
