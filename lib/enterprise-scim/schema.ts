import { z } from "zod";

export const scimSyncStatusSchema = z.enum([
  "SYNCED",
  "PENDING",
  "REVOKED",
  "DEGRADED",
]);

export const idpProtocolSchema = z.enum(["SAML_2_0", "OIDC", "SCIM_2_0"]);

export const mappedTeamRoleSchema = z.enum(["ADMIN", "MANAGER", "MEMBER"]);

export const createEnterpriseScimSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  idpProtocol: idpProtocolSchema.default("OIDC"),
  externalGroupId: z.string().min(1).max(128),
  mappedRole: mappedTeamRoleSchema.default("MEMBER"),
  memberPrincipals: z.array(z.string().min(1).max(128)).min(1).max(200),
  propagationMs: z.number().int().min(1).max(5000).default(18),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchEnterpriseScimSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: scimSyncStatusSchema,
  mappedRole: mappedTeamRoleSchema.optional(),
  reason: z.string().max(256).optional(),
});

export const listEnterpriseScimQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  externalGroupId: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteEnterpriseScimQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateEnterpriseScimInput = z.infer<
  typeof createEnterpriseScimSchema
>;
export type PatchEnterpriseScimInput = z.infer<
  typeof patchEnterpriseScimSchema
>;
export type ListEnterpriseScimQuery = z.infer<
  typeof listEnterpriseScimQuerySchema
>;
