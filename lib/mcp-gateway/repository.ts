import { randomUUID } from "node:crypto";
import {
  McpGatewayError,
  type ListMcpInvocationsFilter,
  type McpApprovalStatus,
  type McpInvocationPayload,
  type McpToolInvocationRecord,
  type McpToolName,
} from "./types";

export interface CreateInvocationRepoInput {
  teamId: string;
  idempotencyKey: string;
  toolName: McpToolName;
  capabilityTokenHash: string;
  approvalStatus: McpApprovalStatus;
  status: McpApprovalStatus;
  version: number;
  auditChecksum: string;
  payloadJson: McpInvocationPayload;
  createdByUserId: string;
}

export interface UpdateInvocationRepoInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  approvalStatus: McpApprovalStatus;
  status: McpApprovalStatus;
  auditChecksum: string;
  payloadJson: McpInvocationPayload;
}

export interface McpGatewayRepository {
  findById(teamId: string, id: string): Promise<McpToolInvocationRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<McpToolInvocationRecord | null>;
  listByTeam(
    teamId: string,
    filter?: ListMcpInvocationsFilter,
  ): Promise<McpToolInvocationRecord[]>;
  create(input: CreateInvocationRepoInput): Promise<McpToolInvocationRecord>;
  updateWithOptimisticLock(
    input: UpdateInvocationRepoInput,
  ): Promise<McpToolInvocationRecord>;
  deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

interface PrismaMcpToolInvocationRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  toolName: string;
  capabilityTokenHash: string;
  approvalStatus: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PrismaMcpToolInvocationDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaMcpToolInvocationRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<PrismaMcpToolInvocationRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, "asc" | "desc">;
    take?: number;
  }): Promise<PrismaMcpToolInvocationRow[]>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<PrismaMcpToolInvocationRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

export interface PrismaMcpClientLike {
  mcpToolInvocation?: PrismaMcpToolInvocationDelegate;
}

function mapRowToRecord(
  row: PrismaMcpToolInvocationRow,
): McpToolInvocationRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    toolName: row.toolName as McpToolName,
    capabilityTokenHash: row.capabilityTokenHash,
    approvalStatus: row.approvalStatus as McpApprovalStatus,
    status: row.status as McpApprovalStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: (row.payloadJson ?? {}) as McpInvocationPayload,
    createdByUserId: row.createdByUserId,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    updatedAt:
      row.updatedAt instanceof Date ? row.updatedAt : new Date(row.updatedAt),
  };
}

export class PrismaMcpGatewayRepository implements McpGatewayRepository {
  private cachedPrisma: PrismaMcpClientLike | null;

  constructor(prismaClient?: PrismaMcpClientLike) {
    this.cachedPrisma = prismaClient ?? null;
  }

  private async getPrisma(): Promise<PrismaMcpToolInvocationDelegate> {
    if (!this.cachedPrisma) {
      const mod = await import("@/lib/prisma");
      this.cachedPrisma = (mod.default ??
        mod) as unknown as PrismaMcpClientLike;
    }
    const delegate = this.cachedPrisma.mcpToolInvocation;
    if (!delegate) {
      throw new McpGatewayError(
        503,
        "PRISMA_DELEGATE_UNAVAILABLE",
        "Prisma delegate mcpToolInvocation is unavailable.",
      );
    }
    return delegate;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<McpToolInvocationRecord | null> {
    const delegate = await this.getPrisma();
    const row = await delegate.findFirst({
      where: { teamId, id },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<McpToolInvocationRecord | null> {
    const delegate = await this.getPrisma();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async listByTeam(
    teamId: string,
    filter?: ListMcpInvocationsFilter,
  ): Promise<McpToolInvocationRecord[]> {
    const delegate = await this.getPrisma();
    const where: Record<string, unknown> = { teamId };
    if (filter?.status) {
      where.status = filter.status;
    }
    if (filter?.toolName) {
      where.toolName = filter.toolName;
    }
    const rows = await delegate.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter?.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    input: CreateInvocationRepoInput,
  ): Promise<McpToolInvocationRecord> {
    const delegate = await this.getPrisma();
    const row = await delegate.create({
      data: {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        toolName: input.toolName,
        capabilityTokenHash: input.capabilityTokenHash,
        approvalStatus: input.approvalStatus,
        status: input.status,
        version: input.version,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
        createdByUserId: input.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithOptimisticLock(
    input: UpdateInvocationRepoInput,
  ): Promise<McpToolInvocationRecord> {
    const delegate = await this.getPrisma();
    const updated = await delegate.updateMany({
      where: {
        teamId: input.teamId,
        id: input.id,
        version: input.expectedVersion,
      },
      data: {
        approvalStatus: input.approvalStatus,
        status: input.status,
        version: input.expectedVersion + 1,
        auditChecksum: input.auditChecksum,
        payloadJson: input.payloadJson,
      },
    });

    if (updated.count === 0) {
      const existing = await this.findById(input.teamId, input.id);
      if (!existing) {
        throw new McpGatewayError(
          404,
          "INVOCATION_NOT_FOUND",
          `MCP invocation "${input.id}" not found for team "${input.teamId}".`,
        );
      }
      throw new McpGatewayError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const refreshed = await this.findById(input.teamId, input.id);
    if (!refreshed) {
      throw new McpGatewayError(
        404,
        "INVOCATION_NOT_FOUND",
        `MCP invocation "${input.id}" was removed during update.`,
      );
    }
    return refreshed;
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const delegate = await this.getPrisma();
    const where: Record<string, unknown> = { teamId, id };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await delegate.deleteMany({ where });
    if (result.count > 0) {
      return true;
    }
    if (expectedVersion !== undefined) {
      const existing = await this.findById(teamId, id);
      if (existing) {
        throw new McpGatewayError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict on delete: expected ${expectedVersion}, found ${existing.version}.`,
          { expectedVersion, currentVersion: existing.version },
        );
      }
    }
    return false;
  }
}

export class InMemoryMcpGatewayRepository implements McpGatewayRepository {
  private readonly store = new Map<string, McpToolInvocationRecord>();

  private compositeKey(teamId: string, id: string): string {
    return `${teamId}::${id}`;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<McpToolInvocationRecord | null> {
    return this.store.get(this.compositeKey(teamId, id)) ?? null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<McpToolInvocationRecord | null> {
    const values = Array.from(this.store.values());
    for (const record of values) {
      if (
        record.teamId === teamId &&
        record.idempotencyKey === idempotencyKey
      ) {
        return record;
      }
    }
    return null;
  }

  async listByTeam(
    teamId: string,
    filter?: ListMcpInvocationsFilter,
  ): Promise<McpToolInvocationRecord[]> {
    const matches = Array.from(this.store.values())
      .filter((record) => {
        if (record.teamId !== teamId) return false;
        if (filter?.status && record.status !== filter.status) return false;
        if (filter?.toolName && record.toolName !== filter.toolName)
          return false;
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return matches.slice(0, filter?.limit ?? 50);
  }

  async create(
    input: CreateInvocationRepoInput,
  ): Promise<McpToolInvocationRecord> {
    const existing = await this.findByIdempotencyKey(
      input.teamId,
      input.idempotencyKey,
    );
    if (existing) {
      throw new McpGatewayError(
        409,
        "DUPLICATE_IDEMPOTENCY_KEY",
        "An invocation with this teamId and idempotencyKey already exists.",
      );
    }
    const now = new Date();
    const record: McpToolInvocationRecord = {
      id: `mcp_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      toolName: input.toolName,
      capabilityTokenHash: input.capabilityTokenHash,
      approvalStatus: input.approvalStatus,
      status: input.status,
      version: input.version,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      createdByUserId: input.createdByUserId,
      createdAt: now,
      updatedAt: now,
    };
    this.store.set(this.compositeKey(record.teamId, record.id), record);
    return record;
  }

  async updateWithOptimisticLock(
    input: UpdateInvocationRepoInput,
  ): Promise<McpToolInvocationRecord> {
    const key = this.compositeKey(input.teamId, input.id);
    const existing = this.store.get(key);
    if (!existing) {
      throw new McpGatewayError(
        404,
        "INVOCATION_NOT_FOUND",
        `MCP invocation "${input.id}" not found for team "${input.teamId}".`,
      );
    }
    if (existing.version !== input.expectedVersion) {
      throw new McpGatewayError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }
    const updated: McpToolInvocationRecord = {
      ...existing,
      approvalStatus: input.approvalStatus,
      status: input.status,
      version: existing.version + 1,
      auditChecksum: input.auditChecksum,
      payloadJson: input.payloadJson,
      updatedAt: new Date(),
    };
    this.store.set(key, updated);
    return updated;
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const key = this.compositeKey(teamId, id);
    const existing = this.store.get(key);
    if (!existing) {
      return false;
    }
    if (expectedVersion !== undefined && existing.version !== expectedVersion) {
      throw new McpGatewayError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict on delete: expected ${expectedVersion}, found ${existing.version}.`,
        { expectedVersion, currentVersion: existing.version },
      );
    }
    this.store.delete(key);
    return true;
  }
}
