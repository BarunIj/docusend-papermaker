import { z } from "zod";

export const apiSdkStatusSchema = z.enum([
  "ACTIVE",
  "ROTATED",
  "REVOKED",
  "DEGRADED",
]);

export const sdkLanguageSchema = z.enum([
  "typescript",
  "python",
  "go",
  "java",
  "rust",
]);

export const createApiKeyGrantSchema = z.object({
  teamId: z.string().min(1).max(128),
  idempotencyKey: z.string().min(4).max(128),
  sdkLanguage: sdkLanguageSchema.default("typescript"),
  contractVersion: z
    .string()
    .regex(/^v\d+\.\d+\.\d+$/, "Expected semver like v1.0.0")
    .default("v1.0.0"),
  scopes: z.array(z.string().min(1).max(64)).min(1).max(32),
  expiresAt: z.string().datetime().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const patchApiKeyGrantSchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  status: apiSdkStatusSchema,
  scopes: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
  reason: z.string().max(256).optional(),
});

export const listApiKeyGrantsQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  status: apiSdkStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const deleteApiKeyGrantQuerySchema = z.object({
  teamId: z.string().min(1).max(128),
  id: z.string().min(1).max(128),
});

export type CreateApiKeyGrantInput = z.infer<typeof createApiKeyGrantSchema>;
export type PatchApiKeyGrantInput = z.infer<typeof patchApiKeyGrantSchema>;
export type ListApiKeyGrantsQuery = z.infer<typeof listApiKeyGrantsQuerySchema>;
