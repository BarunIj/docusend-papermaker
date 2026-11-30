import { z } from "zod";

import { CHECKLIST_STATUSES, DOCUMENT_CATEGORIES } from "../types";

const id = z.string().min(1).max(128);
const reason = z.string().trim().min(3).max(4000);
const date = z.string().datetime({ offset: true }).nullable().optional();
const auditId = id.optional();
const assigneeId = id.nullable().optional();
export const auditActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    title: z.string().trim().min(1).max(200),
    template: z.enum([
      "STARTUP_FUNDRAISING",
      "BUSINESS_ACQUISITION",
      "INVESTMENT_EVALUATION",
      "CORPORATE_REVIEW",
      "FINANCIAL_REVIEW",
    ]),
  }),
  z.object({ action: z.literal("retry"), auditId }),
  z.object({ action: z.literal("cancel"), auditId }),
  z.object({
    action: z.literal("updateChecklist"),
    auditId,
    itemId: id,
    status: z.enum(CHECKLIST_STATUSES).optional(),
    title: z.string().trim().min(1).max(200).optional(),
    required: z.boolean().optional(),
    category: z.enum(DOCUMENT_CATEGORIES).optional(),
    weight: z.number().finite().min(0.1).max(10).optional(),
    assigneeId,
    dueAt: date,
    resolution: z.string().trim().max(4000).optional(),
    matchedDocumentIds: z.array(id).max(200).optional(),
  }),
  z.object({
    action: z.literal("addChecklist"),
    auditId,
    title: z.string().trim().min(1).max(200),
    category: z.enum(DOCUMENT_CATEGORIES),
    required: z.boolean().default(true),
    weight: z.number().finite().min(0.1).max(10).default(1),
  }),
  z.object({
    action: z.literal("updateFinding"),
    auditId,
    findingId: id,
    status: z.enum(["OPEN", "IN_REVIEW", "RESOLVED", "DISMISSED"]).optional(),
    assigneeId,
    resolution: z.string().trim().max(4000).optional(),
    comment: z.string().trim().min(1).max(4000).optional(),
  }),
  z.object({
    action: z.literal("updateClassification"),
    auditId,
    auditDocumentId: id,
    category: z.enum(DOCUMENT_CATEGORIES),
    reason,
  }),
  z.object({
    action: z.literal("compare"),
    auditId,
    documentId: id,
    oldVersionId: id,
    newVersionId: id,
  }),
  z.object({
    action: z.literal("updateSettings"),
    auditId,
    externalAiEnabled: z.boolean(),
    notifyVersionChanges: z.boolean().optional(),
    provider: z.enum(["openai", "vertex"]).default("openai"),
    model: z.string().trim().min(1).max(100).optional(),
    tokenBudget: z.number().int().min(500).max(16000).default(4000),
    reason,
  }),
  z.object({
    action: z.literal("requestDocument"),
    auditId,
    itemId: id,
    reason,
  }),
  z.object({ action: z.literal("deleteAudit"), auditId, reason }),
]);

export type AuditAction = z.infer<typeof auditActionSchema>;
