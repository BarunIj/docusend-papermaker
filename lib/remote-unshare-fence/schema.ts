import { z } from "zod";

export const remoteUnshareStatusSchema = z.enum([
  "ACTIVE",
  "REVOKED",
  "ALLOWLISTED",
  "DEGRADED",
]);

export const createRemoteUnshareFenceSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  linkId: z.string().min(1).max(128),
  blockedAsns: z.array(z.string().min(2).max(32)).max(100).default([]),
  allowlistCidrs: z.array(z.string().min(3).max(64)).max(100).default([]),
  revokeImmediately: z.boolean().default(false),
  revokeLatencyMs: z.number().int().min(1).max(5000).default(18),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchRemoteUnshareFenceSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: remoteUnshareStatusSchema,
  reason: z.string().max(256).optional(),
});

export const listRemoteUnshareFenceQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  linkId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteRemoteUnshareFenceQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateRemoteUnshareFenceInput = z.infer<
  typeof createRemoteUnshareFenceSchema
>;
export type PatchRemoteUnshareFenceInput = z.infer<
  typeof patchRemoteUnshareFenceSchema
>;
