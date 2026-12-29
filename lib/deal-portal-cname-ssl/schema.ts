import { z } from "zod";

export const dealPortalSslStatusSchema = z.enum([
  "PENDING_DNS",
  "ACTIVE_SSL",
  "DNS_ERROR",
  "REVOKED",
  "DEGRADED",
]);

const hostnameRegex =
  /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

export const createDealPortalCnameSslSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .regex(hostnameRegex, "Valid FQDN hostname required"),
  cnameTarget: z
    .string()
    .trim()
    .toLowerCase()
    .regex(hostnameRegex, "Valid CNAME target required")
    .default("edge.docusend.internal"),
  observedCname: z.string().trim().toLowerCase().optional(),
  verifyLatencySec: z.number().int().min(1).max(300).default(35),
  hstsEnabled: z.boolean().default(true),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchDealPortalCnameSslSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: dealPortalSslStatusSchema,
  observedCname: z.string().trim().toLowerCase().optional(),
  verifyLatencySec: z.number().int().min(1).max(300).optional(),
});

export const listDealPortalCnameSslQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  hostname: z.string().min(1).max(253).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteDealPortalCnameSslQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateDealPortalCnameSslInput = z.infer<
  typeof createDealPortalCnameSslSchema
>;
export type PatchDealPortalCnameSslInput = z.infer<
  typeof patchDealPortalCnameSslSchema
>;
