import { z } from "zod";

import { STORAGE_PARTITION_STATUSES, STORAGE_PARTITION_TIERS } from "./types";

export const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

export const storagePartitionStatusSchema = z.enum(STORAGE_PARTITION_STATUSES);

export const storagePartitionTierSchema = z.enum(STORAGE_PARTITION_TIERS);

export const sha256HexSchema = z
  .string()
  .trim()
  .regex(
    SHA256_HEX_REGEX,
    "backupChecksum must be a 64-character SHA-256 hexadecimal digest.",
  )
  .transform((value) => value.toLowerCase());

export const createStoragePartitionSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    idempotencyKey: z
      .string()
      .trim()
      .min(1, "idempotencyKey is required.")
      .max(160),
    partitionKey: z
      .string()
      .trim()
      .min(1, "partitionKey is required.")
      .max(160),
    storageTier: storagePartitionTierSchema.default("HOT"),
    rangeStart: z.string().trim().min(1, "rangeStart is required.").max(128),
    rangeEnd: z.string().trim().min(1, "rangeEnd is required.").max(128),
    rowCount: z.number().int().min(0).default(0),
    sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    backupChecksum: sha256HexSchema,
    status: storagePartitionStatusSchema.default("ACTIVE"),
    payloadJson: z.record(z.unknown()).default({}),
  })
  .refine((data) => data.rangeStart <= data.rangeEnd, {
    message: "rangeStart must be less than or equal to rangeEnd.",
    path: ["rangeEnd"],
  });

export const patchStoragePartitionSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    id: z.string().trim().min(1, "id is required.").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer."),
    storageTier: storagePartitionTierSchema.optional(),
    rowCount: z.number().int().min(0).optional(),
    sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    backupChecksum: sha256HexSchema.optional(),
    status: storagePartitionStatusSchema.optional(),
    payloadJson: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.storageTier !== undefined ||
      data.rowCount !== undefined ||
      data.sizeBytes !== undefined ||
      data.backupChecksum !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message:
        "At least one updatable field (storageTier, rowCount, sizeBytes, backupChecksum, status, payloadJson) is required.",
    },
  );

export const listStoragePartitionsQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  status: storagePartitionStatusSchema.optional(),
  storageTier: storagePartitionTierSchema.optional(),
  partitionKey: z.string().trim().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const deleteStoragePartitionSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  id: z.string().trim().min(1, "id is required.").max(128),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export type CreateStoragePartitionParsed = z.infer<
  typeof createStoragePartitionSchema
>;
export type PatchStoragePartitionParsed = z.infer<
  typeof patchStoragePartitionSchema
>;
export type ListStoragePartitionsQueryParsed = z.infer<
  typeof listStoragePartitionsQuerySchema
>;
export type DeleteStoragePartitionParsed = z.infer<
  typeof deleteStoragePartitionSchema
>;
