import { z } from "zod";

export const NL_AI_EXECUTION_FEATURE_ID = "R35-F80";

export const NlPlanStatusSchema = z.enum([
  "AWAITING_HITL_APPROVAL",
  "APPROVED",
  "EXECUTED",
  "FROZEN",
]);
export type NlPlanStatus = z.infer<typeof NlPlanStatusSchema>;

export const PapermarkMcpToolSchema = z.enum([
  "provision_vdr_room",
  "mint_tracked_link",
  "enforce_nda_and_freeze",
  "analyze_page_dwell_intent",
  "query_vdr_doc_chat",
]);
export type PapermarkMcpTool = z.infer<typeof PapermarkMcpToolSchema>;

export const PlanStepSchema = z.object({
  id: z.string().trim().min(1).max(64),
  tool: PapermarkMcpToolSchema,
  mode: z.enum(["DETERMINISTIC", "AGENTIC"]),
  dependsOn: z.array(z.string().trim().min(1).max(64)).default([]),
  requiresExternalInvite: z.boolean().default(false),
});
export type PlanStep = z.infer<typeof PlanStepSchema>;

export const CreateNlPlanSchema = z.object({
  dataroomId: z.string().trim().min(1).max(128).optional(),
  promptText: z.string().trim().min(5).max(4000),
  steps: z.array(PlanStepSchema).min(1).max(20),
  strictVdrAclScope: z.literal(true).default(true),
  dynamicWatermarkEnforced: z.literal(true).default(true),
  noUnapprovedExternalInvite: z.literal(true).default(true),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
export type CreateNlPlanInput = z.infer<typeof CreateNlPlanSchema>;

export const PatchNlPlanSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  action: z.enum(["APPROVE_HITL", "EXECUTE_PLAN", "FREEZE_REVOKE"]),
  reason: z.string().trim().min(1).max(500).optional(),
});
export type PatchNlPlanInput = z.infer<typeof PatchNlPlanSchema>;

export const DeleteNlPlanSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export const ListNlPlanQuerySchema = z.object({
  status: NlPlanStatusSchema.optional(),
  format: z.enum(["json", "sse"]).default("json"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export interface NlAiExecutionPlanRecord {
  id: string;
  teamId: string;
  dataroomId: string | null;
  promptText: string;
  status: NlPlanStatus;
  requiresHitlApproval: boolean;
  approvedByUserId: string | null;
  approvedAt: string | null;
  frozenAt: string | null;
  guardrailsJson: Record<string, unknown>;
  stepsDagJson: PlanStep[];
  planSignatureHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NlAiExecutionUsageEventRecord {
  id: string;
  teamId: string;
  planId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export class NlAiExecutionError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "NlAiExecutionError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
