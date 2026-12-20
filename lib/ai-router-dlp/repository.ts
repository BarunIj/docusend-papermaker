import { randomUUID } from "node:crypto";
import {
  AiRouterDlpError,
  AiRouterDlpPrismaClientLike,
  AiRoutingTraceRecord,
  AiTenantBudgetLedgerRecord,
  CreateTraceWithBudgetParams,
  UpdateTraceOptimisticParams,
} from "./types";

export interface ListTracesOptions {
  status?: string;
  limit?: number;
  includeDeleted?: boolean;
}

export interface AiRouterDlpRepository {
  findTraceById(
    teamId: string,
    id: string,
    includeDeleted?: boolean,
  ): Promise<AiRoutingTraceRecord | null>;
  findTraceByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiRoutingTraceRecord | null>;
  listTraces(
    teamId: string,
    options?: ListTracesOptions,
  ): Promise<AiRoutingTraceRecord[]>;
  createTraceAndConsumeBudget(
    params: CreateTraceWithBudgetParams,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }>;
  updateTraceOptimistic(
    params: UpdateTraceOptimisticParams,
  ): Promise<AiRoutingTraceRecord>;
  softDeleteTrace(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }>;
  getOrCreateBudgetLedger(
    teamId: string,
    defaultTokenQuota: number,
    initialAuditChecksum: string,
  ): Promise<AiTenantBudgetLedgerRecord>;
  updateBudgetQuota(
    teamId: string,
    tokenQuota: number,
    expectedVersion: number,
    computeLedgerChecksum: CreateTraceWithBudgetParams["computeLedgerChecksum"],
  ): Promise<AiTenantBudgetLedgerRecord>;
}

export class PrismaAiRouterDlpRepository implements AiRouterDlpRepository {
  private prismaClient: AiRouterDlpPrismaClientLike | null;

  constructor(prismaClient?: AiRouterDlpPrismaClientLike) {
    this.prismaClient = prismaClient ?? null;
  }

  private async getPrisma(): Promise<AiRouterDlpPrismaClientLike> {
    if (this.prismaClient) {
      return this.prismaClient;
    }
    const mod = await import("@/lib/prisma");
    const resolved = (mod.default ??
      mod) as unknown as AiRouterDlpPrismaClientLike;
    this.prismaClient = resolved;
    return resolved;
  }

  async findTraceById(
    teamId: string,
    id: string,
    includeDeleted = false,
  ): Promise<AiRoutingTraceRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.aiRoutingTrace.findFirst({
      where: {
        id,
        teamId,
        ...(includeDeleted ? {} : { deletedAt: null }),
      },
    });
  }

  async findTraceByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiRoutingTraceRecord | null> {
    const prisma = await this.getPrisma();
    return prisma.aiRoutingTrace.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
  }

  async listTraces(
    teamId: string,
    options: ListTracesOptions = {},
  ): Promise<AiRoutingTraceRecord[]> {
    const prisma = await this.getPrisma();
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    return prisma.aiRoutingTrace.findMany({
      where: {
        teamId,
        ...(options.status ? { status: options.status } : {}),
        ...(options.includeDeleted ? {} : { deletedAt: null }),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }

  async getOrCreateBudgetLedger(
    teamId: string,
    defaultTokenQuota: number,
    initialAuditChecksum: string,
  ): Promise<AiTenantBudgetLedgerRecord> {
    const prisma = await this.getPrisma();
    const existing = await prisma.aiTenantBudgetLedger.findUnique({
      where: { teamId },
    });
    if (existing) {
      return existing;
    }
    return prisma.aiTenantBudgetLedger.create({
      data: {
        teamId,
        tokenQuota: defaultTokenQuota,
        tokensConsumed: 0,
        costMicrosConsumed: 0,
        version: 1,
        auditChecksum: initialAuditChecksum,
      },
    });
  }

  async createTraceAndConsumeBudget(
    params: CreateTraceWithBudgetParams,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }> {
    const prisma = await this.getPrisma();
    const run = async (client: AiRouterDlpPrismaClientLike) => {
      let ledger = await client.aiTenantBudgetLedger.findUnique({
        where: { teamId: params.teamId },
      });

      if (!ledger) {
        const initialChecksum = params.computeLedgerChecksum({
          teamId: params.teamId,
          tokenQuota: params.defaultTokenQuota,
          tokensConsumed: 0,
          costMicrosConsumed: 0,
          version: 1,
        });
        ledger = await client.aiTenantBudgetLedger.create({
          data: {
            teamId: params.teamId,
            tokenQuota: params.defaultTokenQuota,
            tokensConsumed: 0,
            costMicrosConsumed: 0,
            version: 1,
            auditChecksum: initialChecksum,
          },
        });
      }

      const totalTokens = params.promptTokens + params.completionTokens;
      const nextTokensConsumed = ledger.tokensConsumed + totalTokens;
      if (nextTokensConsumed > ledger.tokenQuota) {
        throw new AiRouterDlpError(
          "TOKEN_BUDGET_EXHAUSTED",
          429,
          `Tenant token budget exhausted (${ledger.tokensConsumed}/${ledger.tokenQuota} used; request requires ${totalTokens} tokens)`,
          {
            teamId: params.teamId,
            tokenQuota: ledger.tokenQuota,
            tokensConsumed: ledger.tokensConsumed,
            requestedTokens: totalTokens,
          },
        );
      }

      const nextCostMicros =
        ledger.costMicrosConsumed + params.estimatedCostMicros;
      const nextVersion = ledger.version + 1;
      const nextLedgerChecksum = params.computeLedgerChecksum({
        teamId: params.teamId,
        tokenQuota: ledger.tokenQuota,
        tokensConsumed: nextTokensConsumed,
        costMicrosConsumed: nextCostMicros,
        version: nextVersion,
      });

      const updatedLedger = await client.aiTenantBudgetLedger.update({
        where: { teamId: params.teamId },
        data: {
          tokensConsumed: nextTokensConsumed,
          costMicrosConsumed: nextCostMicros,
          version: nextVersion,
          auditChecksum: nextLedgerChecksum,
        },
      });

      const trace = await client.aiRoutingTrace.create({
        data: {
          teamId: params.teamId,
          idempotencyKey: params.idempotencyKey,
          selectedModel: params.selectedModel,
          paretoScore: params.paretoScore,
          dlpRedactionCount: params.dlpRedactionCount,
          promptTokens: params.promptTokens,
          completionTokens: params.completionTokens,
          estimatedCostMicros: params.estimatedCostMicros,
          serverLatencyMs: params.serverLatencyMs,
          status: params.status,
          version: 1,
          auditChecksum: params.traceAuditChecksum,
          payloadJson: params.payloadJson,
          createdByUserId: params.createdByUserId,
          deletedAt: null,
        },
      });

      return { trace, ledger: updatedLedger };
    };

    if (typeof prisma.$transaction === "function") {
      return prisma.$transaction(run);
    }
    return run(prisma);
  }

  async updateTraceOptimistic(
    params: UpdateTraceOptimisticParams,
  ): Promise<AiRoutingTraceRecord> {
    const prisma = await this.getPrisma();
    const existing = await prisma.aiRoutingTrace.findFirst({
      where: {
        id: params.id,
        teamId: params.teamId,
        deletedAt: null,
      },
    });

    if (!existing) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `AI routing trace ${params.id} not found`,
      );
    }

    if (existing.version !== params.expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict for trace ${params.id}: expected ${params.expectedVersion}, actual ${existing.version}`,
        {
          expectedVersion: params.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    const nextStatus = params.status ?? existing.status;
    const nextVersion = existing.version + 1;
    const existingPayload =
      existing.payloadJson && typeof existing.payloadJson === "object"
        ? (existing.payloadJson as Record<string, unknown>)
        : {};
    const nextPayload =
      params.notes !== undefined
        ? { ...existingPayload, notes: params.notes }
        : existingPayload;

    const nextChecksum = params.computeTraceChecksum({
      teamId: existing.teamId,
      idempotencyKey: existing.idempotencyKey,
      selectedModel: existing.selectedModel,
      paretoScore: existing.paretoScore,
      dlpRedactionCount: existing.dlpRedactionCount,
      promptTokens: existing.promptTokens,
      completionTokens: existing.completionTokens,
      estimatedCostMicros: existing.estimatedCostMicros,
      serverLatencyMs: existing.serverLatencyMs,
      status: nextStatus,
      version: nextVersion,
      payloadJson: nextPayload,
    });

    const result = await prisma.aiRoutingTrace.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data: {
        status: nextStatus,
        version: nextVersion,
        auditChecksum: nextChecksum,
        payloadJson: nextPayload,
      },
    });

    if (result.count === 0) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Concurrent modification detected for trace ${params.id}`,
      );
    }

    const updated = await prisma.aiRoutingTrace.findFirst({
      where: { id: params.id, teamId: params.teamId },
    });

    if (!updated) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `AI routing trace ${params.id} not found after update`,
      );
    }

    return updated;
  }

  /**
   * Soft-deletes the trace ONLY.
   * NEVER refunds, decrements, or mutates AiTenantBudgetLedger.tokensConsumed or costMicrosConsumed.
   */
  async softDeleteTrace(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }> {
    const prisma = await this.getPrisma();
    const existing = await prisma.aiRoutingTrace.findFirst({
      where: { id, teamId, deletedAt: null },
    });

    if (!existing) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `AI routing trace ${id} not found`,
      );
    }

    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict on delete for trace ${id}: expected ${expectedVersion}, actual ${existing.version}`,
      );
    }

    const deletedAt = new Date();
    const updatedTrace = await prisma.aiRoutingTrace.update({
      where: { id: existing.id },
      data: {
        deletedAt,
        status: "ARCHIVED",
        version: existing.version + 1,
      },
    });

    // Read-only fetch of ledger — NEVER decrement or refund budget consumption on DELETE
    const ledger = await prisma.aiTenantBudgetLedger.findUnique({
      where: { teamId },
    });

    if (!ledger) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `Budget ledger for team ${teamId} not found`,
      );
    }

    return { trace: updatedTrace, ledger };
  }

  async updateBudgetQuota(
    teamId: string,
    tokenQuota: number,
    expectedVersion: number,
    computeLedgerChecksum: CreateTraceWithBudgetParams["computeLedgerChecksum"],
  ): Promise<AiTenantBudgetLedgerRecord> {
    const prisma = await this.getPrisma();
    const existing = await prisma.aiTenantBudgetLedger.findUnique({
      where: { teamId },
    });

    if (!existing) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `Budget ledger for team ${teamId} not found`,
      );
    }

    if (existing.version !== expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict for budget ledger: expected ${expectedVersion}, actual ${existing.version}`,
      );
    }

    const nextVersion = existing.version + 1;
    const nextChecksum = computeLedgerChecksum({
      teamId,
      tokenQuota,
      tokensConsumed: existing.tokensConsumed,
      costMicrosConsumed: existing.costMicrosConsumed,
      version: nextVersion,
    });

    const result = await prisma.aiTenantBudgetLedger.updateMany({
      where: { teamId, version: expectedVersion },
      data: {
        tokenQuota,
        version: nextVersion,
        auditChecksum: nextChecksum,
      },
    });

    if (result.count === 0) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        "Concurrent modification detected on budget ledger",
      );
    }

    const updated = await prisma.aiTenantBudgetLedger.findUnique({
      where: { teamId },
    });

    if (!updated) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `Budget ledger for team ${teamId} not found after update`,
      );
    }

    return updated;
  }
}

export class InMemoryAiRouterDlpRepository implements AiRouterDlpRepository {
  private readonly traces = new Map<string, AiRoutingTraceRecord>();
  private readonly ledgers = new Map<string, AiTenantBudgetLedgerRecord>();

  async findTraceById(
    teamId: string,
    id: string,
    includeDeleted = false,
  ): Promise<AiRoutingTraceRecord | null> {
    const trace = this.traces.get(id);
    if (!trace || trace.teamId !== teamId) {
      return null;
    }
    if (!includeDeleted && trace.deletedAt !== null) {
      return null;
    }
    return { ...trace };
  }

  async findTraceByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AiRoutingTraceRecord | null> {
    for (const trace of this.traces.values()) {
      if (trace.teamId === teamId && trace.idempotencyKey === idempotencyKey) {
        return { ...trace };
      }
    }
    return null;
  }

  async listTraces(
    teamId: string,
    options: ListTracesOptions = {},
  ): Promise<AiRoutingTraceRecord[]> {
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    const items: AiRoutingTraceRecord[] = [];
    for (const trace of this.traces.values()) {
      if (trace.teamId !== teamId) continue;
      if (!options.includeDeleted && trace.deletedAt !== null) continue;
      if (options.status && trace.status !== options.status) continue;
      items.push({ ...trace });
    }
    items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return items.slice(0, limit);
  }

  async getOrCreateBudgetLedger(
    teamId: string,
    defaultTokenQuota: number,
    initialAuditChecksum: string,
  ): Promise<AiTenantBudgetLedgerRecord> {
    const existing = this.ledgers.get(teamId);
    if (existing) {
      return { ...existing };
    }
    const created: AiTenantBudgetLedgerRecord = {
      id: `ledger_${randomUUID()}`,
      teamId,
      tokenQuota: defaultTokenQuota,
      tokensConsumed: 0,
      costMicrosConsumed: 0,
      version: 1,
      auditChecksum: initialAuditChecksum,
      updatedAt: new Date(),
    };
    this.ledgers.set(teamId, created);
    return { ...created };
  }

  async createTraceAndConsumeBudget(
    params: CreateTraceWithBudgetParams,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }> {
    let ledger = this.ledgers.get(params.teamId);
    if (!ledger) {
      const initialChecksum = params.computeLedgerChecksum({
        teamId: params.teamId,
        tokenQuota: params.defaultTokenQuota,
        tokensConsumed: 0,
        costMicrosConsumed: 0,
        version: 1,
      });
      ledger = {
        id: `ledger_${randomUUID()}`,
        teamId: params.teamId,
        tokenQuota: params.defaultTokenQuota,
        tokensConsumed: 0,
        costMicrosConsumed: 0,
        version: 1,
        auditChecksum: initialChecksum,
        updatedAt: new Date(),
      };
      this.ledgers.set(params.teamId, ledger);
    }

    const totalTokens = params.promptTokens + params.completionTokens;
    const nextTokensConsumed = ledger.tokensConsumed + totalTokens;
    if (nextTokensConsumed > ledger.tokenQuota) {
      throw new AiRouterDlpError(
        "TOKEN_BUDGET_EXHAUSTED",
        429,
        `Tenant token budget exhausted (${ledger.tokensConsumed}/${ledger.tokenQuota} used; request requires ${totalTokens} tokens)`,
        {
          teamId: params.teamId,
          tokenQuota: ledger.tokenQuota,
          tokensConsumed: ledger.tokensConsumed,
          requestedTokens: totalTokens,
        },
      );
    }

    const nextCostMicros =
      ledger.costMicrosConsumed + params.estimatedCostMicros;
    const nextVersion = ledger.version + 1;
    const updatedLedger: AiTenantBudgetLedgerRecord = {
      ...ledger,
      tokensConsumed: nextTokensConsumed,
      costMicrosConsumed: nextCostMicros,
      version: nextVersion,
      auditChecksum: params.computeLedgerChecksum({
        teamId: params.teamId,
        tokenQuota: ledger.tokenQuota,
        tokensConsumed: nextTokensConsumed,
        costMicrosConsumed: nextCostMicros,
        version: nextVersion,
      }),
      updatedAt: new Date(),
    };
    this.ledgers.set(params.teamId, updatedLedger);

    const now = new Date();
    const trace: AiRoutingTraceRecord = {
      id: `trace_${randomUUID()}`,
      teamId: params.teamId,
      idempotencyKey: params.idempotencyKey,
      selectedModel: params.selectedModel,
      paretoScore: params.paretoScore,
      dlpRedactionCount: params.dlpRedactionCount,
      promptTokens: params.promptTokens,
      completionTokens: params.completionTokens,
      estimatedCostMicros: params.estimatedCostMicros,
      serverLatencyMs: params.serverLatencyMs,
      status: params.status,
      version: 1,
      auditChecksum: params.traceAuditChecksum,
      payloadJson: params.payloadJson,
      createdByUserId: params.createdByUserId,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.traces.set(trace.id, trace);
    return { trace: { ...trace }, ledger: { ...updatedLedger } };
  }

  async updateTraceOptimistic(
    params: UpdateTraceOptimisticParams,
  ): Promise<AiRoutingTraceRecord> {
    const existing = this.traces.get(params.id);
    if (!existing || existing.teamId !== params.teamId || existing.deletedAt) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `AI routing trace ${params.id} not found`,
      );
    }
    if (existing.version !== params.expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict for trace ${params.id}: expected ${params.expectedVersion}, actual ${existing.version}`,
      );
    }

    const nextStatus = params.status ?? existing.status;
    const nextVersion = existing.version + 1;
    const existingPayload =
      existing.payloadJson && typeof existing.payloadJson === "object"
        ? (existing.payloadJson as Record<string, unknown>)
        : {};
    const nextPayload =
      params.notes !== undefined
        ? { ...existingPayload, notes: params.notes }
        : existingPayload;

    const updated: AiRoutingTraceRecord = {
      ...existing,
      status: nextStatus,
      version: nextVersion,
      payloadJson: nextPayload,
      auditChecksum: params.computeTraceChecksum({
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        selectedModel: existing.selectedModel,
        paretoScore: existing.paretoScore,
        dlpRedactionCount: existing.dlpRedactionCount,
        promptTokens: existing.promptTokens,
        completionTokens: existing.completionTokens,
        estimatedCostMicros: existing.estimatedCostMicros,
        serverLatencyMs: existing.serverLatencyMs,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayload,
      }),
      updatedAt: new Date(),
    };
    this.traces.set(updated.id, updated);
    return { ...updated };
  }

  async softDeleteTrace(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<{
    trace: AiRoutingTraceRecord;
    ledger: AiTenantBudgetLedgerRecord;
  }> {
    const existing = this.traces.get(id);
    if (!existing || existing.teamId !== teamId || existing.deletedAt) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `AI routing trace ${id} not found`,
      );
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict on delete for trace ${id}: expected ${expectedVersion}, actual ${existing.version}`,
      );
    }

    const updated: AiRoutingTraceRecord = {
      ...existing,
      status: "ARCHIVED",
      deletedAt: new Date(),
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.traces.set(id, updated);

    // Immutable budget ledger: NEVER decrement tokensConsumed or costMicrosConsumed
    const ledger = this.ledgers.get(teamId);
    if (!ledger) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `Budget ledger for team ${teamId} not found`,
      );
    }

    return { trace: { ...updated }, ledger: { ...ledger } };
  }

  async updateBudgetQuota(
    teamId: string,
    tokenQuota: number,
    expectedVersion: number,
    computeLedgerChecksum: CreateTraceWithBudgetParams["computeLedgerChecksum"],
  ): Promise<AiTenantBudgetLedgerRecord> {
    const existing = this.ledgers.get(teamId);
    if (!existing) {
      throw new AiRouterDlpError(
        "NOT_FOUND",
        404,
        `Budget ledger for team ${teamId} not found`,
      );
    }
    if (existing.version !== expectedVersion) {
      throw new AiRouterDlpError(
        "VERSION_CONFLICT",
        409,
        `Version conflict for budget ledger: expected ${expectedVersion}, actual ${existing.version}`,
      );
    }

    const nextVersion = existing.version + 1;
    const updated: AiTenantBudgetLedgerRecord = {
      ...existing,
      tokenQuota,
      version: nextVersion,
      auditChecksum: computeLedgerChecksum({
        teamId,
        tokenQuota,
        tokensConsumed: existing.tokensConsumed,
        costMicrosConsumed: existing.costMicrosConsumed,
        version: nextVersion,
      }),
      updatedAt: new Date(),
    };
    this.ledgers.set(teamId, updated);
    return { ...updated };
  }
}
