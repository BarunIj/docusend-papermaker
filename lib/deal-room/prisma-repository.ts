import {
  type DealPackageOption,
  type DealRoomRecord,
  type DealRoomSessionRecord,
  type DealRoomStageEventRecord,
  type DealStage,
} from "./types";

export interface DealRoomRepository {
  createDealRoom(input: {
    teamId: string;
    slug: string;
    title: string;
    currency: string;
    documensoTemplateId: string | null;
    stripeAccountId: string | null;
    calComBookingUrl: string | null;
    packages: DealPackageOption[];
  }): Promise<DealRoomRecord>;
  listDealRoomsByTeam(teamId: string): Promise<DealRoomRecord[]>;
  findDealRoomBySlug(slug: string): Promise<DealRoomRecord | null>;
  findSession(
    dealRoomId: string,
    buyerEmail: string,
  ): Promise<DealRoomSessionRecord | null>;
  upsertSession(
    session: Omit<DealRoomSessionRecord, "id" | "createdAt" | "updatedAt"> & {
      id?: string;
      expectedVersion?: number;
    },
  ): Promise<DealRoomSessionRecord | null>;
  findStageEventByKey(
    idempotencyKey: string,
  ): Promise<DealRoomStageEventRecord | null>;
  recordStageEvent(input: {
    sessionId: string;
    teamId: string;
    fromStage: DealStage | null;
    toStage: DealStage;
    idempotencyKey: string;
    metadataJson: string;
  }): Promise<DealRoomStageEventRecord>;
}

function hydrateRoom(row: {
  id: string;
  teamId: string;
  slug: string;
  title: string;
  currency: string;
  documensoTemplateId: string | null;
  stripeAccountId: string | null;
  calComBookingUrl: string | null;
  packagesJson: string;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}): DealRoomRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    slug: row.slug,
    title: row.title,
    currency: row.currency,
    documensoTemplateId: row.documensoTemplateId,
    stripeAccountId: row.stripeAccountId,
    calComBookingUrl: row.calComBookingUrl,
    packages: JSON.parse(row.packagesJson) as DealPackageOption[],
    active: row.active,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaDealRoomRepository implements DealRoomRepository {
  async createDealRoom(input: {
    teamId: string;
    slug: string;
    title: string;
    currency: string;
    documensoTemplateId: string | null;
    stripeAccountId: string | null;
    calComBookingUrl: string | null;
    packages: DealPackageOption[];
  }): Promise<DealRoomRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.dealRoom.create({
      data: {
        teamId: input.teamId,
        slug: input.slug,
        title: input.title,
        currency: input.currency,
        documensoTemplateId: input.documensoTemplateId,
        stripeAccountId: input.stripeAccountId,
        calComBookingUrl: input.calComBookingUrl,
        packagesJson: JSON.stringify(input.packages),
      },
    });
    return hydrateRoom(row);
  }

  async listDealRoomsByTeam(teamId: string): Promise<DealRoomRecord[]> {
    const { default: prisma } = await import("@/lib/prisma");
    const rows = await prisma.dealRoom.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(hydrateRoom);
  }

  async findDealRoomBySlug(slug: string): Promise<DealRoomRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.dealRoom.findUnique({ where: { slug } });
    return row ? hydrateRoom(row) : null;
  }

  async findSession(
    dealRoomId: string,
    buyerEmail: string,
  ): Promise<DealRoomSessionRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.dealRoomSession.findUnique({
      where: { dealRoomId_buyerEmail: { dealRoomId, buyerEmail } },
    });
    if (!row) return null;
    return { ...row, stage: row.stage as DealStage };
  }

  async upsertSession(
    session: Omit<DealRoomSessionRecord, "id" | "createdAt" | "updatedAt"> & {
      id?: string;
      expectedVersion?: number;
    },
  ): Promise<DealRoomSessionRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    if (!session.id) {
      const created = await prisma.dealRoomSession.create({
        data: {
          dealRoomId: session.dealRoomId,
          teamId: session.teamId,
          buyerEmail: session.buyerEmail,
          buyerName: session.buyerName,
          stage: session.stage,
          selectedPackageId: session.selectedPackageId,
          quotedAmountCents: session.quotedAmountCents,
          signatureEnvelopeId: session.signatureEnvelopeId,
          signedAt: session.signedAt,
          paymentIntentId: session.paymentIntentId,
          paidAt: session.paidAt,
          bookingId: session.bookingId,
          bookedAt: session.bookedAt,
          version: 1,
        },
      });
      return { ...created, stage: created.stage as DealStage };
    }

    const expected = session.expectedVersion ?? session.version;
    const updated = await prisma.dealRoomSession.updateMany({
      where: { id: session.id, version: expected },
      data: {
        buyerName: session.buyerName,
        stage: session.stage,
        selectedPackageId: session.selectedPackageId,
        quotedAmountCents: session.quotedAmountCents,
        signatureEnvelopeId: session.signatureEnvelopeId,
        signedAt: session.signedAt,
        paymentIntentId: session.paymentIntentId,
        paidAt: session.paidAt,
        bookingId: session.bookingId,
        bookedAt: session.bookedAt,
        version: expected + 1,
      },
    });
    if (updated.count === 0) return null;
    const fresh = await prisma.dealRoomSession.findUnique({
      where: { id: session.id },
    });
    return fresh ? { ...fresh, stage: fresh.stage as DealStage } : null;
  }

  async findStageEventByKey(
    idempotencyKey: string,
  ): Promise<DealRoomStageEventRecord | null> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.dealRoomStageEvent.findUnique({
      where: { idempotencyKey },
    });
    if (!row) return null;
    return {
      ...row,
      fromStage: row.fromStage as DealStage | null,
      toStage: row.toStage as DealStage,
    };
  }

  async recordStageEvent(input: {
    sessionId: string;
    teamId: string;
    fromStage: DealStage | null;
    toStage: DealStage;
    idempotencyKey: string;
    metadataJson: string;
  }): Promise<DealRoomStageEventRecord> {
    const { default: prisma } = await import("@/lib/prisma");
    const row = await prisma.dealRoomStageEvent.create({ data: input });
    return {
      ...row,
      fromStage: row.fromStage as DealStage | null,
      toStage: row.toStage as DealStage,
    };
  }
}
