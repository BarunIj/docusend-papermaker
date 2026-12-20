import type {
  DeploymentReleaseMetaRecord,
  DeploymentStatus,
  ListDeploymentReleasesOptions,
} from "./types";

export interface CreateDeploymentReleaseRecordData {
  teamId: string;
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  bootLatencySec: number;
  bundleSha256: string;
  status: DeploymentStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateDeploymentReleaseRecordData {
  id: string;
  teamId: string;
  expectedVersion: number;
  status: DeploymentStatus;
  bootLatencySec: number;
  airGapped: boolean;
  bundleSha256: string;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  nextVersion: number;
}

export interface SovereignDeployRepository {
  listByTeam(
    teamId: string,
    options?: ListDeploymentReleasesOptions,
  ): Promise<DeploymentReleaseMetaRecord[]>;
  findById(
    teamId: string,
    id: string,
  ): Promise<DeploymentReleaseMetaRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DeploymentReleaseMetaRecord | null>;
  create(
    data: CreateDeploymentReleaseRecordData,
  ): Promise<DeploymentReleaseMetaRecord>;
  updateWithVersion(
    data: UpdateDeploymentReleaseRecordData,
  ): Promise<DeploymentReleaseMetaRecord | null>;
  deleteById(teamId: string, id: string): Promise<boolean>;
}

function normalizeRecord(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  releaseTag: string;
  chartVersion: string;
  airGapped: boolean;
  bootLatencySec: number;
  bundleSha256: string;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): DeploymentReleaseMetaRecord {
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
    releaseTag: row.releaseTag,
    chartVersion: row.chartVersion,
    airGapped: row.airGapped,
    bootLatencySec: row.bootLatencySec,
    bundleSha256: row.bundleSha256,
    status: row.status as DeploymentStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaSovereignDeployRepository implements SovereignDeployRepository {
  private async getPrisma() {
    const { default: prisma } = await import("@/lib/prisma");
    return prisma;
  }

  async listByTeam(
    teamId: string,
    options?: ListDeploymentReleasesOptions,
  ): Promise<DeploymentReleaseMetaRecord[]> {
    const prisma = await this.getPrisma();
    const where: Record<string, unknown> = { teamId };
    if (options?.releaseTag) {
      where.releaseTag = options.releaseTag;
    }
    if (options?.status) {
      where.status = options.status;
    }
    const rows = await prisma.deploymentReleaseMeta.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: options?.limit ?? 50,
    });
    return rows.map((row) => normalizeRecord(row));
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<DeploymentReleaseMetaRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.deploymentReleaseMeta.findFirst({
      where: { id, teamId },
    });
    return row ? normalizeRecord(row) : null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DeploymentReleaseMetaRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.deploymentReleaseMeta.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? normalizeRecord(row) : null;
  }

  async create(
    data: CreateDeploymentReleaseRecordData,
  ): Promise<DeploymentReleaseMetaRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.deploymentReleaseMeta.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        releaseTag: data.releaseTag,
        chartVersion: data.chartVersion,
        airGapped: data.airGapped,
        bootLatencySec: data.bootLatencySec,
        bundleSha256: data.bundleSha256,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return normalizeRecord(row);
  }

  async updateWithVersion(
    data: UpdateDeploymentReleaseRecordData,
  ): Promise<DeploymentReleaseMetaRecord | null> {
    const prisma = await this.getPrisma();
    const result = await prisma.deploymentReleaseMeta.updateMany({
      where: {
        id: data.id,
        teamId: data.teamId,
        version: data.expectedVersion,
      },
      data: {
        status: data.status,
        bootLatencySec: data.bootLatencySec,
        airGapped: data.airGapped,
        bundleSha256: data.bundleSha256,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        version: data.nextVersion,
      },
    });
    if (result.count === 0) {
      return null;
    }
    return this.findById(data.teamId, data.id);
  }

  async deleteById(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    const result = await prisma.deploymentReleaseMeta.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
