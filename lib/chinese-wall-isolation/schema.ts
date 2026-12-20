import { z } from "zod";

export const chineseWallStatusSchema = z.enum([
  "ACTIVE",
  "SIMULATED",
  "REVOKED",
  "DEGRADED",
]);

export const isolatedGroupSchema = z.object({
  groupId: z.string().trim().min(1).max(128),
  label: z.string().trim().min(1).max(200),
  stage: z.string().trim().min(1).max(64).default("STAGE_1"),
  isCleanTeam: z.boolean().default(false),
  memberIds: z.array(z.string().trim().min(1).max(128)).max(500).default([]),
  allowedDocumentIds: z
    .array(z.string().trim().min(1).max(128))
    .max(2000)
    .default([]),
});

export const accessAttemptSchema = z.object({
  viewerGroupId: z.string().trim().min(1).max(128),
  viewerId: z.string().trim().min(1).max(128),
  targetGroupId: z.string().trim().min(1).max(128),
  documentId: z.string().trim().min(1).max(128),
  isCleanTeamMember: z.boolean().optional(),
});

export const listChineseWallPoliciesQuerySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  dataroomId: z.string().trim().min(1).max(128).optional(),
  status: chineseWallStatusSchema.optional(),
});

export const createChineseWallPolicySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(4).max(128),
  dataroomId: z.string().trim().min(1).max(128),
  isolatedGroups: z.array(isolatedGroupSchema).min(1).max(50),
  cleanTeamOnly: z.boolean().default(true),
  status: chineseWallStatusSchema.optional(),
  notes: z.string().trim().max(2000).optional(),
  simulateAttempts: z.array(accessAttemptSchema).max(500).optional(),
});

export const updateChineseWallPolicySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  status: chineseWallStatusSchema.optional(),
  cleanTeamOnly: z.boolean().optional(),
  isolatedGroups: z.array(isolatedGroupSchema).min(1).max(50).optional(),
  notes: z.string().trim().max(2000).optional(),
  simulateAttempts: z.array(accessAttemptSchema).max(500).optional(),
});

export const deleteChineseWallPolicySchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1).optional(),
});

export type CreateChineseWallPolicyInput = z.infer<
  typeof createChineseWallPolicySchema
>;
export type UpdateChineseWallPolicyInput = z.infer<
  typeof updateChineseWallPolicySchema
>;
export type DeleteChineseWallPolicyInput = z.infer<
  typeof deleteChineseWallPolicySchema
>;
export type ListChineseWallPoliciesQuery = z.infer<
  typeof listChineseWallPoliciesQuerySchema
>;
