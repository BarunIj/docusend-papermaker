import { z } from "zod";
import { GRAPH_SYNC_STATUSES } from "./types";

export const graphSyncStatusSchema = z.enum(GRAPH_SYNC_STATUSES);

export const graphEdgeSchema = z.object({
  from: z.string().trim().min(1, "Edge 'from' node is required").max(200),
  to: z.string().trim().min(1, "Edge 'to' node is required").max(200),
  relation: z.string().trim().min(1, "Edge 'relation' is required").max(120),
});

export const graphEdgesArraySchema = z.array(graphEdgeSchema).max(500);

export const payloadJsonSchema = z.record(z.unknown());

export const createGraphSyncEntitySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required")
    .max(128),
  entityKey: z.string().trim().min(1, "entityKey is required").max(200),
  entityType: z.string().trim().min(1).max(80).default("DOCUMENT"),
  edgesJson: graphEdgesArraySchema.default([]),
  hopDepth: z.number().int().min(1).max(6).default(2),
  queryP95Ms: z.number().int().min(0).max(60_000).default(85),
  status: graphSyncStatusSchema.default("INDEXED"),
  payloadJson: payloadJsonSchema.default({}),
});

export const updateGraphSyncEntitySchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required").max(128),
    id: z.string().trim().min(1, "id is required").max(128),
    expectedVersion: z
      .number()
      .int()
      .min(1, "expectedVersion must be a positive integer"),
    entityKey: z.string().trim().min(1).max(200).optional(),
    entityType: z.string().trim().min(1).max(80).optional(),
    edgesJson: graphEdgesArraySchema.optional(),
    hopDepth: z.number().int().min(1).max(6).optional(),
    queryP95Ms: z.number().int().min(0).max(60_000).optional(),
    status: graphSyncStatusSchema.optional(),
    payloadJson: payloadJsonSchema.optional(),
  })
  .refine(
    (data) =>
      data.entityKey !== undefined ||
      data.entityType !== undefined ||
      data.edgesJson !== undefined ||
      data.hopDepth !== undefined ||
      data.queryP95Ms !== undefined ||
      data.status !== undefined ||
      data.payloadJson !== undefined,
    {
      message: "At least one mutable field must be provided for update.",
    },
  );

export const deleteGraphSyncEntitySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  id: z.string().trim().min(1, "id is required").max(128),
});

export const listGraphSyncEntitiesQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required").max(128),
  entityKey: z.string().trim().min(1).max(200).optional(),
  status: graphSyncStatusSchema.optional(),
  rootNode: z.string().trim().min(1).max(200).optional(),
  maxHops: z.coerce.number().int().min(1).max(6).default(2),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type CreateGraphSyncEntitySchemaInput = z.input<
  typeof createGraphSyncEntitySchema
>;
export type UpdateGraphSyncEntitySchemaInput = z.input<
  typeof updateGraphSyncEntitySchema
>;
export type DeleteGraphSyncEntitySchemaInput = z.input<
  typeof deleteGraphSyncEntitySchema
>;
export type ListGraphSyncEntitiesQueryInput = z.output<
  typeof listGraphSyncEntitiesQuerySchema
>;
