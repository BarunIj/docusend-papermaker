import type {
  PitchNarrationDeckRecord,
  PitchNarrationDeckStatus,
} from "./types";

export interface CreateDeckRepositoryData {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  mediaStreamUrl: string;
  chaptersJson: unknown;
  watermarkedStream: boolean;
  status: PitchNarrationDeckStatus;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
}

export interface UpdateDeckRepositoryPatch {
  mediaStreamUrl?: string;
  chaptersJson?: unknown;
  watermarkedStream?: boolean;
  status?: PitchNarrationDeckStatus;
  version: number;
  auditChecksum: string;
  payloadJson?: unknown;
}

export interface PitchNarrationDeckRepository {
  findById(
    teamId: string,
    id: string,
  ): Promise<PitchNarrationDeckRecord | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchNarrationDeckRecord | null>;
  listByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<PitchNarrationDeckRecord[]>;
  create(data: CreateDeckRepositoryData): Promise<PitchNarrationDeckRecord>;
  updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateDeckRepositoryPatch,
  ): Promise<PitchNarrationDeckRecord | null>;
  delete(teamId: string, id: string): Promise<boolean>;
}

export class PrismaPitchNarrationDeckRepository implements PitchNarrationDeckRepository {
  async findById(
    teamId: string,
    id: string,
  ): Promise<PitchNarrationDeckRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pitchNarrationDeck.findFirst({
      where: { id, teamId },
    });
    return row as PitchNarrationDeckRecord | null;
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<PitchNarrationDeckRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pitchNarrationDeck.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
    });
    return row as PitchNarrationDeckRecord | null;
  }

  async listByTeam(
    teamId: string,
    documentId?: string,
  ): Promise<PitchNarrationDeckRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const where: { teamId: string; documentId?: string } = { teamId };
    if (documentId) {
      where.documentId = documentId;
    }
    const rows = await prisma.pitchNarrationDeck.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });
    return rows as PitchNarrationDeckRecord[];
  }

  async create(
    data: CreateDeckRepositoryData,
  ): Promise<PitchNarrationDeckRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.pitchNarrationDeck.create({
      data: {
        teamId: data.teamId,
        idempotencyKey: data.idempotencyKey,
        documentId: data.documentId,
        mediaStreamUrl: data.mediaStreamUrl,
        chaptersJson: data.chaptersJson as object,
        watermarkedStream: data.watermarkedStream,
        status: data.status,
        version: data.version,
        auditChecksum: data.auditChecksum,
        payloadJson: data.payloadJson as object,
        createdByUserId: data.createdByUserId,
      },
    });
    return row as PitchNarrationDeckRecord;
  }

  async updateWithOptimisticLock(
    teamId: string,
    id: string,
    expectedVersion: number,
    patch: UpdateDeckRepositoryPatch,
  ): Promise<PitchNarrationDeckRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const updateResult = await prisma.pitchNarrationDeck.updateMany({
      where: { id, teamId, version: expectedVersion },
      data: {
        ...(patch.mediaStreamUrl !== undefined
          ? { mediaStreamUrl: patch.mediaStreamUrl }
          : {}),
        ...(patch.chaptersJson !== undefined
          ? { chaptersJson: patch.chaptersJson as object }
          : {}),
        ...(patch.watermarkedStream !== undefined
          ? { watermarkedStream: patch.watermarkedStream }
          : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        version: patch.version,
        auditChecksum: patch.auditChecksum,
        ...(patch.payloadJson !== undefined
          ? { payloadJson: patch.payloadJson as object }
          : {}),
      },
    });
    if (updateResult.count === 0) {
      return null;
    }
    const updated = await prisma.pitchNarrationDeck.findFirst({
      where: { id, teamId },
    });
    return updated as PitchNarrationDeckRecord | null;
  }

  async delete(teamId: string, id: string): Promise<boolean> {
    const { default: prisma } = await import("@/lib/prisma");
    const result = await prisma.pitchNarrationDeck.deleteMany({
      where: { id, teamId },
    });
    return result.count > 0;
  }
}
