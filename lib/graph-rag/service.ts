import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeGraphEntityChecksum } from "./crypto";
import {
  PrismaGraphRagRepository,
  type GraphRagRepository,
} from "./repository";
import {
  FEATURE_ID,
  GRAPH_RAG_EVENT_SOURCE,
  GRAPH_RAG_EVENT_TYPE,
  GraphRagServiceError,
  type CreateGraphSyncEntityInput,
  type GraphEdge,
  type GraphRagCloudEvent,
  type GraphRagDeleteResult,
  type GraphRagListResult,
  type GraphRagMutationResult,
  type GraphSyncEntityRecord,
  type ListGraphSyncEntitiesFilter,
  type NeighborhoodHopResult,
  type UpdateGraphSyncEntityInput,
} from "./types";

export interface CycleDetectionResult {
  hasCycle: boolean;
  cyclePath: string[];
}

/**
 * Deterministic 3-color DFS cycle detection over directed LightRAG edges.
 * Rejects self-loops and any directed cycle so multi-hop traversal stays a DAG.
 */
export function detectGraphCycle(edges: GraphEdge[]): CycleDetectionResult {
  const adjacency = new Map<string, string[]>();
  const nodes = new Set<string>();

  for (const edge of edges) {
    if (edge.from === edge.to) {
      return { hasCycle: true, cyclePath: [edge.from, edge.to] };
    }
    nodes.add(edge.from);
    nodes.add(edge.to);
    const neighbors = adjacency.get(edge.from);
    if (neighbors) {
      neighbors.push(edge.to);
    } else {
      adjacency.set(edge.from, [edge.to]);
    }
  }

  // 0 = unvisited (white), 1 = visiting (gray), 2 = visited (black)
  const color = new Map<string, number>();
  const stack: string[] = [];

  function dfs(node: string): string[] | null {
    color.set(node, 1);
    stack.push(node);

    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const nextColor = color.get(next) ?? 0;
      if (nextColor === 1) {
        const cycleStartIdx = stack.indexOf(next);
        return [...stack.slice(cycleStartIdx), next];
      }
      if (nextColor === 0) {
        const found = dfs(next);
        if (found) return found;
      }
    }

    stack.pop();
    color.set(node, 2);
    return null;
  }

  for (const node of nodes) {
    if ((color.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle) {
        return { hasCycle: true, cyclePath: cycle };
      }
    }
  }

  return { hasCycle: false, cyclePath: [] };
}

export function assertAcyclicGraph(edges: GraphEdge[]): void {
  const result = detectGraphCycle(edges);
  if (result.hasCycle) {
    throw new GraphRagServiceError(
      400,
      "GRAPH_CYCLE_DETECTED",
      `Cyclic graph edges are not allowed: ${result.cyclePath.join(" -> ")}`,
      { cyclePath: result.cyclePath },
    );
  }
}

/**
 * Multi-hop BFS neighborhood traversal (defaults to 2-hop LightRAG enrichment).
 */
export function traverseMultiHopNeighborhood(
  edges: GraphEdge[],
  rootEntityKey: string,
  maxHops = 2,
): NeighborhoodHopResult {
  const clampedMaxHops = Math.max(0, Math.floor(maxHops));
  const outgoing = new Map<string, GraphEdge[]>();

  for (const edge of edges) {
    const list = outgoing.get(edge.from);
    if (list) {
      list.push(edge);
    } else {
      outgoing.set(edge.from, [edge]);
    }
  }

  const hopMap: Record<string, number> = { [rootEntityKey]: 0 };
  const visitedNodes: string[] = [rootEntityKey];
  const traversedEdges: GraphEdge[] = [];
  const queue: Array<{ node: string; depth: number }> = [
    { node: rootEntityKey, depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= clampedMaxHops) {
      continue;
    }

    const nextEdges = outgoing.get(current.node) ?? [];
    for (const edge of nextEdges) {
      traversedEdges.push(edge);
      if (hopMap[edge.to] === undefined) {
        hopMap[edge.to] = current.depth + 1;
        visitedNodes.push(edge.to);
        queue.push({ node: edge.to, depth: current.depth + 1 });
      }
    }
  }

  return {
    rootEntityKey,
    maxHops: clampedMaxHops,
    nodes: visitedNodes,
    edges: traversedEdges,
    hopMap,
  };
}

export interface GraphRagServiceOptions {
  repository?: GraphRagRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
  onEvent?: (event: GraphRagCloudEvent) => void;
}

export class GraphRagService {
  private readonly repository: GraphRagRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;
  private readonly onEvent?: (event: GraphRagCloudEvent) => void;

  constructor(options: GraphRagServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaGraphRagRepository();
    // 5 failures within a 30s sliding window opens the tenant circuit
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
    this.onEvent = options.onEvent;
  }

  private assertTenantIsolation(
    actor: AuthenticatedTeamContext,
    requestedTeamId: string,
  ): void {
    if (actor.teamId !== requestedTeamId) {
      throw new GraphRagServiceError(
        403,
        "TENANT_ISOLATION_VIOLATION",
        "Cross-tenant access is forbidden.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new GraphRagServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Rate limit exceeded for tenant LightRAG operations.",
        {
          retryAfterSec: decision.retryAfterSec,
          remaining: decision.remaining,
        },
      );
    }
  }

  private emitEvent(
    action: "created" | "updated" | "deleted",
    actor: AuthenticatedTeamContext,
    entityId: string,
    entity?: GraphSyncEntityRecord,
  ): GraphRagCloudEvent {
    const event = createCloudEvent({
      type: GRAPH_RAG_EVENT_TYPE,
      source: GRAPH_RAG_EVENT_SOURCE,
      subject: `${actor.teamId}/${entityId}`,
      data: {
        featureId: FEATURE_ID,
        action,
        teamId: actor.teamId,
        entityId,
        entityKey: entity?.entityKey,
        status: entity?.status,
        version: entity?.version,
        hopDepth: entity?.hopDepth,
        auditChecksum: entity?.auditChecksum,
        actorUserId: actor.userId,
      },
    });
    if (this.onEvent) {
      this.onEvent(event);
    }
    return event;
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new GraphRagServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "GraphRAG service is temporarily degraded for this tenant; circuit breaker is open.",
      );
    }

    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof GraphRagServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  async listEntities(
    actor: AuthenticatedTeamContext,
    filter: ListGraphSyncEntitiesFilter & {
      rootNode?: string;
      maxHops?: number;
    },
  ): Promise<GraphRagListResult> {
    this.assertTenantIsolation(actor, filter.teamId);
    this.enforceRateLimit(actor.teamId);

    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(actor.teamId, nowMs)) {
      return {
        featureId: FEATURE_ID,
        items: [],
        total: 0,
        degraded: true,
      };
    }

    try {
      const items = await this.repository.listByTeam({
        teamId: actor.teamId,
        entityKey: filter.entityKey,
        status: filter.status,
        limit: filter.limit,
      });
      this.circuitBreaker.recordSuccess(actor.teamId);

      let neighborhood: NeighborhoodHopResult | undefined;
      if (filter.rootNode) {
        const allEdges = items.flatMap((item) => item.edgesJson);
        neighborhood = traverseMultiHopNeighborhood(
          allEdges,
          filter.rootNode,
          filter.maxHops ?? 2,
        );
      }

      const anyDegraded = items.some((item) => item.status === "DEGRADED");
      return {
        featureId: FEATURE_ID,
        items,
        total: items.length,
        degraded: anyDegraded,
        ...(neighborhood ? { neighborhood } : {}),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(actor.teamId, this.now());
      if (this.circuitBreaker.isOpen(actor.teamId, this.now())) {
        return {
          featureId: FEATURE_ID,
          items: [],
          total: 0,
          degraded: true,
        };
      }
      throw error;
    }
  }

  async createEntity(
    actor: AuthenticatedTeamContext,
    input: CreateGraphSyncEntityInput,
  ): Promise<GraphRagMutationResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(actor.teamId);

    // Reject cyclic edges before persistence
    assertAcyclicGraph(input.edgesJson);

    return this.runWithCircuitBreaker(actor.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        actor.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const event = this.emitEvent("created", actor, existing.id, existing);
        const neighborhood = traverseMultiHopNeighborhood(
          existing.edgesJson,
          existing.entityKey,
          existing.hopDepth,
        );
        return {
          entity: existing,
          idempotentReplay: true,
          event,
          neighborhood,
        };
      }

      const auditChecksum = computeGraphEntityChecksum(
        {
          teamId: actor.teamId,
          idempotencyKey: input.idempotencyKey,
          entityKey: input.entityKey,
          entityType: input.entityType,
          edgesJson: input.edgesJson,
          hopDepth: input.hopDepth,
          queryP95Ms: input.queryP95Ms,
          status: input.status,
          version: 1,
          payloadJson: input.payloadJson,
        },
        this.signingSecret,
      );

      let created: GraphSyncEntityRecord;
      try {
        created = await this.repository.create({
          teamId: actor.teamId,
          idempotencyKey: input.idempotencyKey,
          entityKey: input.entityKey,
          entityType: input.entityType,
          edgesJson: input.edgesJson,
          hopDepth: input.hopDepth,
          queryP95Ms: input.queryP95Ms,
          status: input.status,
          version: 1,
          auditChecksum,
          payloadJson: input.payloadJson,
          createdByUserId: actor.userId,
        });
      } catch (err) {
        const prismaErr = err as { code?: string };
        if (prismaErr?.code === "P2002") {
          const replayed = await this.repository.findByIdempotencyKey(
            actor.teamId,
            input.idempotencyKey,
          );
          if (replayed) {
            const event = this.emitEvent(
              "created",
              actor,
              replayed.id,
              replayed,
            );
            const neighborhood = traverseMultiHopNeighborhood(
              replayed.edgesJson,
              replayed.entityKey,
              replayed.hopDepth,
            );
            return {
              entity: replayed,
              idempotentReplay: true,
              event,
              neighborhood,
            };
          }
        }
        throw err;
      }

      const event = this.emitEvent("created", actor, created.id, created);
      const neighborhood = traverseMultiHopNeighborhood(
        created.edgesJson,
        created.entityKey,
        created.hopDepth,
      );

      return {
        entity: created,
        idempotentReplay: false,
        event,
        neighborhood,
      };
    });
  }

  async updateEntity(
    actor: AuthenticatedTeamContext,
    input: UpdateGraphSyncEntityInput,
  ): Promise<GraphRagMutationResult> {
    this.assertTenantIsolation(actor, input.teamId);
    this.enforceRateLimit(actor.teamId);

    if (input.edgesJson !== undefined) {
      assertAcyclicGraph(input.edgesJson);
    }

    return this.runWithCircuitBreaker(actor.teamId, async () => {
      const existing = await this.repository.findById(actor.teamId, input.id);
      if (!existing) {
        throw new GraphRagServiceError(
          404,
          "ENTITY_NOT_FOUND",
          `GraphSyncEntity "${input.id}" was not found for this team.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new GraphRagServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            actualVersion: existing.version,
          },
        );
      }

      const nextEntityKey = input.entityKey ?? existing.entityKey;
      const nextEntityType = input.entityType ?? existing.entityType;
      const nextEdges = input.edgesJson ?? existing.edgesJson;
      const nextHopDepth = input.hopDepth ?? existing.hopDepth;
      const nextQueryP95Ms = input.queryP95Ms ?? existing.queryP95Ms;
      const nextStatus = input.status ?? existing.status;
      const nextPayload = input.payloadJson ?? existing.payloadJson;
      const nextVersion = existing.version + 1;

      const auditChecksum = computeGraphEntityChecksum(
        {
          teamId: actor.teamId,
          idempotencyKey: existing.idempotencyKey,
          entityKey: nextEntityKey,
          entityType: nextEntityType,
          edgesJson: nextEdges,
          hopDepth: nextHopDepth,
          queryP95Ms: nextQueryP95Ms,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayload,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock(
        actor.teamId,
        input.id,
        input.expectedVersion,
        {
          entityKey: input.entityKey,
          entityType: input.entityType,
          edgesJson: input.edgesJson,
          hopDepth: input.hopDepth,
          queryP95Ms: input.queryP95Ms,
          status: input.status,
          payloadJson: input.payloadJson,
          auditChecksum,
        },
      );

      if (!updated) {
        throw new GraphRagServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict while updating GraphSyncEntity "${input.id}".`,
          { expectedVersion: input.expectedVersion },
        );
      }

      const event = this.emitEvent("updated", actor, updated.id, updated);
      const neighborhood = traverseMultiHopNeighborhood(
        updated.edgesJson,
        updated.entityKey,
        updated.hopDepth,
      );

      return {
        entity: updated,
        idempotentReplay: false,
        event,
        neighborhood,
      };
    });
  }

  async deleteEntity(
    actor: AuthenticatedTeamContext,
    teamId: string,
    id: string,
  ): Promise<GraphRagDeleteResult> {
    this.assertTenantIsolation(actor, teamId);
    this.enforceRateLimit(actor.teamId);

    return this.runWithCircuitBreaker(actor.teamId, async () => {
      const deleted = await this.repository.delete(actor.teamId, id);
      if (!deleted) {
        throw new GraphRagServiceError(
          404,
          "ENTITY_NOT_FOUND",
          `GraphSyncEntity "${id}" was not found for this team.`,
        );
      }

      const event = this.emitEvent("deleted", actor, id);
      return {
        featureId: FEATURE_ID,
        deleted: true,
        id,
        teamId: actor.teamId,
        event,
      };
    });
  }

  resetResilience(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
  }
}

let defaultServiceSingleton: GraphRagService | null = null;

export function getDefaultGraphRagService(): GraphRagService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new GraphRagService();
  }
  return defaultServiceSingleton;
}
