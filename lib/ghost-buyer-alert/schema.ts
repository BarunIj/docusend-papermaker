import { z } from "zod";

export const ghostBuyerStatusSchema = z.enum([
  "OPEN",
  "VPN_SUPPRESSED",
  "ACKNOWLEDGED",
  "DISMISSED",
  "DEGRADED",
]);

export const createGhostBuyerAlertSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  dataroomId: z.string().min(1).max(128),
  asnConfidence: z.number().min(0).max(1),
  isKnownVpnAsn: z.boolean().default(false),
  distinctForwardDevices: z.number().int().min(1).max(500).default(2),
  alertLatencyMin: z.number().int().min(1).max(180).default(4),
  digestSummary: z.string().min(1).max(1000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchGhostBuyerAlertSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: ghostBuyerStatusSchema,
  reason: z.string().max(256).optional(),
});

export const listGhostBuyerAlertQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  dataroomId: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteGhostBuyerAlertQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateGhostBuyerAlertInput = z.infer<
  typeof createGhostBuyerAlertSchema
>;
export type PatchGhostBuyerAlertInput = z.infer<
  typeof patchGhostBuyerAlertSchema
>;
