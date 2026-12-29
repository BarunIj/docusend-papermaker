import type {
  AllowedCapability,
  CreateExtensionRecordData,
  ExtensionStatus,
  InstalledExtensionRecord,
  ListExtensionsFilter,
  UpdateExtensionRecordData,
} from "./types";

export interface PluginRuntimeRepository {
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InstalledExtensionRecord | null>;
  findById(
    teamId: string,
    id: string,
  ): Promise<InstalledExtensionRecord | null>;
  listByTeam(filter: ListExtensionsFilter): Promise<InstalledExtensionRecord[]>;
  create(data: CreateExtensionRecordData): Promise<InstalledExtensionRecord>;
  updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateExtensionRecordData,
  ): Promise<InstalledExtensionRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

function mapRow(row: {
  id: string;
  teamId: string;
  idempotencyKey: string;
  pluginKey: string;
  hookPoint: string;
  capabilitiesJson: unknown;
  coldStartMs: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}): InstalledExtensionRecord {
  const capabilities = Array.isArray(row.capabilitiesJson)
    ? (row.capabilitiesJson as AllowedCapability[])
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
    pluginKey: row.pluginKey,
    hookPoint: row.hookPoint,
    capabilitiesJson: capabilities,
    coldStartMs: row.coldStartMs,
    status: row.status as ExtensionStatus,
    version: row.version,
    auditChecksum: row.auditChecksum,
    payloadJson: payload,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaPluginRuntimeRepository implements PluginRuntimeRepository {
  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<InstalledExtensionRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.installedExtension.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row ? mapRow(row) : null;
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<InstalledExtensionRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.installedExtension.findFirst({
      where: { id, teamId },
    });
    return row ? mapRow(row) : null;
  }

  async listByTeam(
    filter: ListExtensionsFilter,
  ): Promise<InstalledExtensionRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const rows = await prisma.installedExtension.findMany({
      where: {
        teamId: filter.teamId,
        ...(filter.pluginKey ? { pluginKey: filter.pluginKey } : {}),
        ...(filter.status ? { status: filter.status } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: Math.min(Math.max(filter.limit ?? 50, 1), 100),
    });
    return rows.map(mapRow);
  }

  async create(
    data: CreateExtensionRecordData,
  ): Promise<InstalledExtensionRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.installedExtension.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        pluginKey: data.pluginKey,
        hookPoint: data.hookPoint,
        capabilitiesJson: data.capabilitiesJson,
        coldStartMs: data.coldStartMs,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson,
        createdByUserId: data.createdByUserId,
      },
    });
    return mapRow(row);
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateExtensionRecordData,
  ): Promise<InstalledExtensionRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.installedExtension.updateMany({
      where: {
        id,
        teamId,
        version: expectedVersion,
      },
      data: {
        ...(data.hookPoint !== undefined ? { hookPoint: data.hookPoint } : {}),
        ...(data.capabilitiesJson !== undefined
          ? { capabilitiesJson: data.capabilitiesJson }
          : {}),
        ...(data.coldStartMs !== undefined
          ? { coldStartMs: data.coldStartMs }
          : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.payloadJson !== undefined
          ? { payloadJson: data.payloadJson }
          : {}),
        auditChecksum: data.auditChecksum,
        version: { increment: 1 },
      },
    });

    if (result.count === 0) {
      return null;
    }

    const updated = await prisma.installedExtension.findFirst({
      where: { id, teamId },
    });
    return updated ? mapRow(updated) : null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.installedExtension.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
