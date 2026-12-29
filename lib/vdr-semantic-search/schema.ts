import { z } from "zod";

import { VDR_SEARCH_STATUSES } from "./types";

export const vdrSearchStatusSchema = z.enum(VDR_SEARCH_STATUSES);

export const matchedBboxSchema = z
  .object({
    documentId: z.string().trim().min(1).max(200),
    folderId: z.string().trim().min(1).max(200),
    page: z.number().int().min(1).max(100_000),
    x0: z.number().finite().min(0),
    y0: z.number().finite().min(0),
    x1: z.number().finite().gt(0),
    y1: z.number().finite().gt(0),
    citationText: z.string().max(2000).optional(),
    score: z.number().finite().min(0).max(1).optional(),
    pdfJsDeepLink: z.string().max(1000).optional(),
  })
  .refine((b) => b.x1 > b.x0, {
    message: "matchedBbox.x1 must be greater than matchedBbox.x0",
    path: ["x1"],
  })
  .refine((b) => b.y1 > b.y0, {
    message: "matchedBbox.y1 must be greater than matchedBbox.y0",
    path: ["y1"],
  });

export const createVdrSemanticSearchSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(255),
  dataroomId: z.string().trim().min(1).max(128),
  queryText: z.string().trim().min(1).max(2000),
  matchedBbox: matchedBboxSchema,
  allowedFolderIds: z.array(z.string().trim().min(1).max(200)).optional(),
  searchLatencyMs: z.number().int().min(0).max(60_000).optional(),
  status: vdrSearchStatusSchema.optional(),
  payloadJson: z.record(z.unknown()).optional(),
});

export const updateVdrSemanticSearchStatusSchema = z.object({
  id: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: vdrSearchStatusSchema,
  searchLatencyMs: z.number().int().min(0).max(60_000).optional(),
  matchedBbox: matchedBboxSchema.optional(),
  allowedFolderIds: z.array(z.string().trim().min(1).max(200)).optional(),
  payloadJson: z.record(z.unknown()).optional(),
});

export const listVdrSemanticSearchSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  dataroomId: z.string().trim().min(1).max(128).optional(),
  status: vdrSearchStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const deleteVdrSemanticSearchSchema = z.object({
  id: z.string().trim().min(1).max(128),
  teamId: z.string().trim().min(1).max(128),
});
