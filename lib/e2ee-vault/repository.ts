import type {
  E2eeVaultStatus,
  ListVaultEntriesQuery,
  SecurityAuditLedgerRecord,
} from "./types";

export interface CreateLedgerPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  status: E2eeVaultStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateLedgerPersistenceInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: E2eeVaultStatus;
  keyWrapAlgo: string;
  ciphertextHash: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface E2eeVaultRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<SecurityAuditLedgerRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SecurityAuditLedgerRecord | null>;
  list(
    query: ListVaultEntriesQuery,
  ): Promise<{ items: SecurityAuditLedgerRecord[]; total: number }>;
  create(
    data: CreateLedgerPersistenceInput,
  ): Promise<SecurityAuditLedgerRecord>;
  updateWithOptimisticLock(
    params: UpdateLedgerPersistenceInput,
  ): Promise<SecurityAuditLedgerRecord | null>;
  deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean>;
}

export interface RawSecurityAuditLedgerRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  vaultId: string;
  keyWrapAlgo: string;
  ciphertextHash: string;
  rebacDecision: string;
  actorPrincipal: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityAuditLedgerPrismaDelegate {
  findFirst(args: {
    where: Record<string, unknown>;
  }): Promise<RawSecurityAuditLedgerRow | null>;
  findUnique(args: {
    where: Record<string, unknown>;
  }): Promise<RawSecurityAuditLedgerRow | null>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, unknown>;
    take?: number;
    skip?: number;
  }): Promise<RawSecurityAuditLedgerRow[]>;
  count(args: { where: Record<string, unknown> }): Promise<number>;
  create(args: {
    data: Record<string, unknown>;
  }): Promise<RawSecurityAuditLedgerRow>;
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): Promise<{ count: number }>;
  deleteMany(args: {
    where: Record<string, unknown>;
  }): Promise<{ count: number }>;
}

function normalizeRow(
  row: RawSecurityAuditLedgerRow,
): SecurityAuditLedgerRecord {
  const payload =
    row.payloadJson &&
    typeof row.payloadJson === "object" &&
    !Array.isArray(row.payloadJson)
      ? (row.payloadJson as Record<string, unknown>)
      : {};

  return {
    id: row.id,
    teamId: row.teamId,
    idempotencyKey: row.idempotencyKey,
    vaultId: row.vaultId,
    keyWrapAlgo: row.keyWrapAlgo,
    ciphertextHash: row.ciphertextHash,
    rebacDecision: row.rebacDecision,
    actorPrincipal: row.actorPrincipal,
    status: row.status as E2eeVaultStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaE2eeVaultRepository implements E2eeVaultRepository {
  private readonly injectedDelegate?: SecurityAuditLedgerPrismaDelegate;

  constructor(delegate?: SecurityAuditLedgerPrismaDelegate) {
    this.injectedDelegate = delegate;
  }

  private async getDelegate(): Promise<SecurityAuditLedgerPrismaDelegate> {
    if (this.injectedDelegate) {
      return this.injectedDelegate;
    }
    const { default: prisma } = await import("@/lib/prisma");
    return (
      prisma as unknown as {
        securityAuditLedger: SecurityAuditLedgerPrismaDelegate;
      }
    ).securityAuditLedger;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<SecurityAuditLedgerRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findFirst({
      where: { id, teamId },
    });
    return row ? normalizeRow(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<SecurityAuditLedgerRecord | null> {
    const delegate = await this.getDelegate();
    const row = await delegate.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? normalizeRow(row) : null;
  }

  async list(
    query: ListVaultEntriesQuery,
  ): Promise<{ items: SecurityAuditLedgerRecord[]; total: number }> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      teamId: query.teamId,
    };
    if (query.vaultId) {
      where.vaultId = query.vaultId;
    }
    if (query.status) {
      where.status = query.status;
    }

    const [rows, total] = await Promise.all([
      delegate.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: query.limit,
        skip: query.offset,
      }),
      delegate.count({ where }),
    ]);

    return {
      items: rows.map(normalizeRow),
      total,
    };
  }

  async create(
    data: CreateLedgerPersistenceInput,
  ): Promise<SecurityAuditLedgerRecord> {
    const delegate = await this.getDelegate();
    const row = await delegate.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        vaultId: data.vaultId,
        keyWrapAlgo: data.keyWrapAlgo,
        ciphertextHash: data.ciphertextHash,
        rebacDecision: data.rebacDecision,
        actorPrincipal: data.actorPrincipal,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return normalizeRow(row);
  }

  async updateWithOptimisticLock(
    params: UpdateLedgerPersistenceInput,
  ): Promise<SecurityAuditLedgerRecord | null> {
    const delegate = await this.getDelegate();
    const updated = await delegate.updateMany({
      where: {
        id: params.id,
        teamId: params.teamId,
        version: params.expectedVersion,
      },
      data: {
        status: params.status,
        keyWrapAlgo: params.keyWrapAlgo,
        ciphertextHash: params.ciphertextHash,
        auditChecksum: params.auditChecksum,
        payloadJson: params.payloadJson,
        version: { increment: 1 },
      },
    });

    if (updated.count === 0) {
      return null;
    }

    const refreshed = await delegate.findFirst({
      where: {
        id: params.id,
        teamId: params.teamId,
      },
    });
    return refreshed ? normalizeRow(refreshed) : null;
  }

  async deleteById(
    teamId: string,
    id: string,
    expectedVersion?: number,
  ): Promise<boolean> {
    const delegate = await this.getDelegate();
    const where: Record<string, unknown> = {
      id,
      teamId,
    };
    if (expectedVersion !== undefined) {
      where.version = expectedVersion;
    }
    const result = await delegate.deleteMany({ where });
    return result.count > 0;
  }
}
