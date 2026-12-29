import { z } from "zod";

export const excelCellMaskingStatusSchema = z.enum([
  "ACTIVE",
  "PAUSED",
  "REVOKED",
  "DEGRADED",
]);

export const excelCellInputSchema = z.object({
  column: z.string().trim().min(1).max(64),
  displayValue: z.string().max(4096),
  formula: z.string().max(4096).nullable().optional(),
});

export const excelSheetInputSchema = z.object({
  tabName: z.string().trim().min(1).max(128),
  hidden: z.boolean().optional(),
  rows: z.array(z.array(excelCellInputSchema).max(500)).max(2000),
});

export const createPolicyBodySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128),
  maskedTabs: z.array(z.string().trim().min(1).max(128)).max(200).default([]),
  maskedColumns: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
  stripFormulas: z.boolean().default(true),
  allowRawDownload: z.boolean().default(false),
  sheets: z.array(excelSheetInputSchema).max(50).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const updatePolicyBodySchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    teamId: z.string().trim().min(1).max(128),
    expectedVersion: z.number().int().positive(),
    status: excelCellMaskingStatusSchema.optional(),
    maskedTabs: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
    maskedColumns: z
      .array(z.string().trim().min(1).max(64))
      .max(500)
      .optional(),
    stripFormulas: z.boolean().optional(),
    allowRawDownload: z.boolean().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.maskedTabs !== undefined ||
      data.maskedColumns !== undefined ||
      data.stripFormulas !== undefined ||
      data.allowRawDownload !== undefined ||
      data.metadata !== undefined,
    { message: "At least one mutable field must be provided." },
  );

export const listPoliciesQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128).optional(),
  status: excelCellMaskingStatusSchema.optional(),
});

export const deletePolicyQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export type CreatePolicyBody = z.infer<typeof createPolicyBodySchema>;
export type UpdatePolicyBody = z.infer<typeof updatePolicyBodySchema>;
export type ListPoliciesQuery = z.infer<typeof listPoliciesQuerySchema>;
export type DeletePolicyQuery = z.infer<typeof deletePolicyQuerySchema>;
