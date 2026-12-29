import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F28" as const;

export const GRAPH_RAG_EVENT_TYPE =
  "com.signet.r35.r42_lightrag_multi_hop_context_enrichment.v1" as const;

export const GRAPH_RAG_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/graph-rag" as const;

export const GRAPH_SYNC_STATUSES = [
  "INDEXED",
  "ENRICHING",
  "STALE",
  "DEGRADED",
] as const;

export type GraphSyncStatus = (typeof GRAPH_SYNC_STATUSES)[number];

export interface GraphEdge {
  from: string;
  to: string;
  relation: string;
}

export interface GraphSyncEntityRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  entityKey: string;
  entityType: string;
  edgesJson: GraphEdge[];
  hopDepth: number;
  queryP95Ms: number;
  status: GraphSyncStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateGraphSyncEntityInput {
  teamId: string;
  idempotencyKey: string;
  entityKey: string;
  entityType: string;
  edgesJson: GraphEdge[];
  hopDepth: number;
  queryP95Ms: number;
  status: GraphSyncStatus;
  payloadJson: Record<string, unknown>;
}

export interface UpdateGraphSyncEntityInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  entityKey?: string;
  entityType?: string;
  edgesJson?: GraphEdge[];
  hopDepth?: number;
  queryP95Ms?: number;
  status?: GraphSyncStatus;
  payloadJson?: Record<string, unknown>;
}

export interface ListGraphSyncEntitiesFilter {
  teamId: string;
  entityKey?: string;
  status?: GraphSyncStatus;
  limit?: number;
}

export interface NeighborhoodHopResult {
  rootEntityKey: string;
  maxHops: number;
  nodes: string[];
  edges: GraphEdge[];
  hopMap: Record<string, number>;
}

export interface GraphRagCloudEventData {
  featureId: typeof FEATURE_ID;
  action: "created" | "updated" | "deleted";
  teamId: string;
  entityId: string;
  entityKey?: string;
  status?: GraphSyncStatus;
  version?: number;
  hopDepth?: number;
  auditChecksum?: string;
  actorUserId: string;
}

export type GraphRagCloudEvent = CloudEventEnvelope<GraphRagCloudEventData>;

export interface GraphRagMutationResult {
  entity: GraphSyncEntityRecord;
  idempotentReplay: boolean;
  event: GraphRagCloudEvent;
  neighborhood: NeighborhoodHopResult;
}

export interface GraphRagListResult {
  featureId: typeof FEATURE_ID;
  items: GraphSyncEntityRecord[];
  total: number;
  degraded: boolean;
  neighborhood?: NeighborhoodHopResult;
}

export interface GraphRagDeleteResult {
  featureId: typeof FEATURE_ID;
  deleted: true;
  id: string;
  teamId: string;
  event: GraphRagCloudEvent;
}

export class GraphRagServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "GraphRagServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}
