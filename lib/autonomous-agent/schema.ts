import { z } from "zod";

export const agentRunStatusSchema = z.enum([
  "PLANNED",
  "RUNNING",
  "COMPLETED",
  "ABORTED",
  "DEGRADED",
]);

export const planGraphNodeSchema = z.object({
  id: z.string().min(1).max(64),
  action: z.string().min(1).max(128),
  dependsOn: z.array(z.string().min(1).max(64)).max(16).default([]),
});

export const createAutonomousAgentSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  goalSummary: z.string().min(3).max(500),
  maxSteps: z.number().int().min(1).max(32).default(8),
  spinUpMs: z.number().int().min(1).max(15000).default(620),
  planNodes: z.array(planGraphNodeSchema).min(1).max(32),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchAutonomousAgentSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: agentRunStatusSchema,
  stepsExecuted: z.number().int().min(0).max(32).optional(),
  reason: z.string().max(256).optional(),
});

export const listAutonomousAgentQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  status: agentRunStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteAutonomousAgentQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateAutonomousAgentInput = z.infer<
  typeof createAutonomousAgentSchema
>;
export type PatchAutonomousAgentInput = z.infer<
  typeof patchAutonomousAgentSchema
>;
