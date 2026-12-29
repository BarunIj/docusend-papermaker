import { z } from "zod";
import { E2EE_VAULT_STATUSES, KEY_WRAP_ALGORITHMS } from "./types";

export const e2eeVaultStatusSchema = z.enum(E2EE_VAULT_STATUSES);

export const keyWrapAlgoSchema = z.enum(KEY_WRAP_ALGORITHMS);

export const safeIdentifierSchema = z
  .string()
  .trim()
  .min(1, "Identifier is required.")
  .max(128, "Identifier must be 128 characters or fewer.")
  .regex(/^[a-zA-Z0-9._:-]+$/, "Identifier contains unsupported characters.");

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1, "idempotencyKey is required.")
  .max(128, "idempotencyKey must be 128 characters or fewer.");

export const ciphertextHashSchema = z
  .string()
  .trim()
  .regex(
    /^[a-fA-F0-9]{64}$/,
    "ciphertextHash must be a 64-character hexadecimal SHA-256 digest.",
  )
  .transform((v) => v.toLowerCase());

export const payloadJsonSchema = z.record(z.string(), z.unknown());

export const createVaultEntryBodySchema = z.object({
  teamId: safeIdentifierSchema,
  idempotencyKey: idempotencyKeySchema,
  vaultId: safeIdentifierSchema,
  keyWrapAlgo: keyWrapAlgoSchema.default("AES-256-GCM"),
  ciphertextHash: ciphertextHashSchema,
  actorPrincipal: z.string().trim().min(1).max(200).optional(),
  status: e2eeVaultStatusSchema.default("SEALED"),
  payloadJson: payloadJsonSchema.optional(),
});

export const patchVaultEntryBodySchema = z
  .object({
    id: safeIdentifierSchema,
    teamId: safeIdentifierSchema,
    expectedVersion: z.number().int().positive(),
    status: e2eeVaultStatusSchema.optional(),
    keyWrapAlgo: keyWrapAlgoSchema.optional(),
    ciphertextHash: ciphertextHashSchema.optional(),
    payloadJson: payloadJsonSchema.optional(),
  })
  .refine(
    (data) =>
      data.status !== undefined ||
      data.keyWrapAlgo !== undefined ||
      data.ciphertextHash !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one mutable field (status, keyWrapAlgo, ciphertextHash, or payloadJson) must be provided.",
    },
  );

export const listVaultEntriesQuerySchema = z.object({
  teamId: safeIdentifierSchema,
  vaultId: safeIdentifierSchema.optional(),
  status: e2eeVaultStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const deleteVaultEntrySchema = z.object({
  id: safeIdentifierSchema,
  teamId: safeIdentifierSchema,
  expectedVersion: z.coerce.number().int().positive().optional(),
});

export type CreateVaultEntryBody = z.infer<typeof createVaultEntryBodySchema>;
export type PatchVaultEntryBody = z.infer<typeof patchVaultEntryBodySchema>;
export type ListVaultEntriesQueryParsed = z.infer<
  typeof listVaultEntriesQuerySchema
>;
export type DeleteVaultEntryParsed = z.infer<typeof deleteVaultEntrySchema>;
