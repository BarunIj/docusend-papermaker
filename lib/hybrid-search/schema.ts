import { z } from "zod";

export const teamMemberRoleSchema = z.enum(["ADMIN", "MANAGER", "MEMBER"]);

export const searchCheckpointStatusSchema = z.enum([
  "SYNCED",
  "SYNCING",
  "STALE",
  "PAUSED",
  "FAILED",
]);

export const indexedSearchDocumentSchema = z.object({
  docId: z.string().trim().min(1).max(128),
  title: z.string().trim().min(1).max(256),
  content: z.string().trim().min(1).max(32_000),
  embedding: z
    .array(z.number().finite())
    .min(2, "Embedding vector must contain at least 2 dimensions")
    .max(1536),
  aclRoles: z
    .array(teamMemberRoleSchema)
    .min(1, "At least one R22 ACL role is required"),
  aclUserIds: z.array(z.string().trim().min(1).max(128)).max(256).optional(),
  aclTeamId: z.string().trim().min(1).max(128).optional(),
  metadata: z.record(z.unknown()).optional(),
  updatedAt: z.string().datetime().optional(),
});

export const createCheckpointSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  idempotencyKey: z.string().trim().min(4).max(128),
  indexName: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(
      /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
      "indexName must start with an alphanumeric character and contain only alphanumeric, dot, underscore, or hyphen characters",
    ),
  cursorToken: z.string().trim().min(1).max(256),
  status: searchCheckpointStatusSchema.default("SYNCED"),
  documents: z.array(indexedSearchDocumentSchema).max(500).default([]),
  rrfK: z.number().int().min(1).max(1000).default(60),
  bm25K1: z.number().min(0.1).max(5).default(1.5),
  bm25B: z.number().min(0).max(1).default(0.75),
  lexicalWeight: z.number().min(0).max(10).default(0.5),
  vectorWeight: z.number().min(0).max(10).default(0.5),
  query: z.string().trim().min(1).max(512).optional(),
  queryEmbedding: z.array(z.number().finite()).min(2).max(1536).optional(),
  topK: z.number().int().min(1).max(100).default(10),
});

export const updateCheckpointSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  cursorToken: z.string().trim().min(1).max(256).optional(),
  status: searchCheckpointStatusSchema.optional(),
  documents: z.array(indexedSearchDocumentSchema).max(500).optional(),
  rrfK: z.number().int().min(1).max(1000).optional(),
  bm25K1: z.number().min(0.1).max(5).optional(),
  bm25B: z.number().min(0).max(1).optional(),
  lexicalWeight: z.number().min(0).max(10).optional(),
  vectorWeight: z.number().min(0).max(10).optional(),
});

export const deleteCheckpointSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128),
});

export const queryHybridSearchSchema = z.object({
  teamId: z.string().trim().min(1).max(128),
  id: z.string().trim().min(1).max(128).optional(),
  indexName: z.string().trim().min(1).max(128).optional(),
  query: z.string().trim().min(1).max(512).optional(),
  queryEmbedding: z.array(z.number().finite()).min(2).max(1536).optional(),
  topK: z.coerce.number().int().min(1).max(100).default(10),
  stream: z.boolean().optional(),
});

export type CreateCheckpointInput = z.infer<typeof createCheckpointSchema>;
export type UpdateCheckpointInput = z.infer<typeof updateCheckpointSchema>;
export type DeleteCheckpointInput = z.infer<typeof deleteCheckpointSchema>;
export type QueryHybridSearchInput = z.infer<typeof queryHybridSearchSchema>;
