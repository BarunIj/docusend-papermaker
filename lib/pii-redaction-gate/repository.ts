import type {
  ListScansInput,
  PiiFinding,
  PiiRedactionGateRecord,
  PiiRedactionGateStatus,
} from "./types";

export interface CreateRepositoryScanData {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  findingsCount: number;
  findingsJson: PiiFinding[];
  status: PiiRedactionGateStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateRepositoryScanData {
  status: PiiRedactionGateStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
}

export interface PiiRedactionGateRepository {
  findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PiiRedactionGateRecord | null>;
  findById(teamId: string, id: string): Promise<PiiRedactionGateRecord | null>;
  list(
    teamId: string,
    input?: ListScansInput,
  ): Promise<PiiRedactionGateRecord[]>;
  create(data: CreateRepositoryScanData): Promise<PiiRedactionGateRecord>;
  updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryScanData,
  ): Promise<PiiRedactionGateRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

interface PrismaPiiRedactionGateRow {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  findingsCount: number;
  findingsJson: unknown;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

function mapRowToRecord(
  row: PrismaPiiRedactionGateRow,
): PiiRedactionGateRecord {
  const findings = Array.isArray(row.findingsJson)
    ? (row.findingsJson as PiiFinding[])
    : [];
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
    documentId: row.documentId,
    findingsCount: row.findingsCount,
    findingsJson: findings,
    status: row.status as PiiRedactionGateStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaPiiRedactionGateRepository implements PiiRedactionGateRepository {
  private async getClient() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async findByTeamAndIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PiiRedactionGateRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.piiRedactionGateScan.findUnique({
      where: {
        teamId_idempotencyKey: { teamId, idempotencyKey },
      },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<PiiRedactionGateRecord | null> {
    const prisma = await this.getClient();
    const row = await prisma.piiRedactionGateScan.findFirst({
      where: { id, teamId },
    });
    return row ? mapRowToRecord(row) : null;
  }

  async list(
    teamId: string,
    input: ListScansInput = {},
  ): Promise<PiiRedactionGateRecord[]> {
    const prisma = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (input.documentId) where.documentId = input.documentId;
    if (input.status) where.status = input.status;
    const rows = await prisma.piiRedactionGateScan.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: input.limit ?? 50,
    });
    return rows.map(mapRowToRecord);
  }

  async create(
    data: CreateRepositoryScanData,
  ): Promise<PiiRedactionGateRecord> {
    const prisma = await this.getClient();
    const row = await prisma.piiRedactionGateScan.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        findingsCount: data.findingsCount,
        findingsJson: data.findingsJson as unknown as object,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRowToRecord(row);
  }

  async updateWithVersion(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateRepositoryScanData,
  ): Promise<PiiRedactionGateRecord | null> {
    const prisma = await this.getClient();
    const result = await prisma.piiRedactionGateScan.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as unknown as object,
      },
    });
    if (result.count === 0) {
      return null;
    }
    const updated = await prisma.piiRedactionGateScan.findFirst({
      where: { id, teamId },
    });
    return updated ? mapRowToRecord(updated) : null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getClient();
    const result = await prisma.piiRedactionGateScan.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
