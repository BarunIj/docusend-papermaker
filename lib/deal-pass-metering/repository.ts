import { randomUUID } from "node:crypto";
import type {
  CreateDealPassData,
  CreateUsageEventData,
  DealPassRepository,
  DealPassSubscriptionRecord,
  DealPassUsageEventRecord,
  UpdateDealPassData,
} from "./types";

function toRecordObject(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function mapPrismaPass(row: {
  id: string;
  teamId: string;
  dealId: string;
  skuCode: string;
  priceCents: number;
  currency: string;
  status: string;
  startsAt: Date;
  expiresAt: Date;
  annualUpgradeCreditCents: number;
  upgradedToAnnualAt: Date | null;
  invoiceProviderRef: string | null;
  webhookSignatureHex: string;
  idempotencyKey: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): DealPassSubscriptionRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    dealId: row.dealId,
    skuCode: row.skuCode,
    priceCents: row.priceCents,
    currency: row.currency,
    status: row.status,
    startsAt: new Date(row.startsAt),
    expiresAt: new Date(row.expiresAt),
    annualUpgradeCreditCents: row.annualUpgradeCreditCents,
    upgradedToAnnualAt: row.upgradedToAnnualAt
      ? new Date(row.upgradedToAnnualAt)
      : null,
    invoiceProviderRef: row.invoiceProviderRef,
    webhookSignatureHex: row.webhookSignatureHex,
    idempotencyKey: row.idempotencyKey,
    version: row.version,
    deletedAt: row.deletedAt ? new Date(row.deletedAt) : null,
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
  };
}

function mapPrismaEvent(row: {
  id: string;
  teamId: string;
  passId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: unknown;
  createdAt: Date;
}): DealPassUsageEventRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    passId: row.passId,
    actorId: row.actorId,
    eventType: row.eventType,
    units: row.units,
    idempotencyKey: row.idempotencyKey,
    eventHash: row.eventHash,
    metadataJson: toRecordObject(row.metadataJson),
    createdAt: new Date(row.createdAt),
  };
}

/**
 * Production Prisma repository calling prisma.dealPassSubscription and
 * prisma.dealPassUsageEvent directly via lazy import.
 */
export class PrismaDealPassRepository implements DealPassRepository {
  private async getPrisma() {
    const mod = await import("@/lib/prisma");
    return mod.default;
  }

  async listPassesByTeam(
    teamId: string,
  ): Promise<DealPassSubscriptionRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.dealPassSubscription.findMany({
      where: { teamId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(mapPrismaPass);
  }

  async listUsageEventsByTeam(
    teamId: string,
    limit = 100,
  ): Promise<DealPassUsageEventRecord[]> {
    const prisma = await this.getPrisma();
    const rows = await prisma.dealPassUsageEvent.findMany({
      where: { teamId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(mapPrismaEvent);
  }

  async findPassById(
    teamId: string,
    id: string,
  ): Promise<DealPassSubscriptionRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealPassSubscription.findFirst({
      where: { id, teamId, deletedAt: null },
    });
    return row ? mapPrismaPass(row) : null;
  }

  async findPassByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassSubscriptionRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealPassSubscription.findFirst({
      where: { teamId, idempotencyKey, deletedAt: null },
    });
    return row ? mapPrismaPass(row) : null;
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassUsageEventRecord | null> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealPassUsageEvent.findFirst({
      where: { teamId, idempotencyKey },
    });
    return row ? mapPrismaEvent(row) : null;
  }

  async createPassWithEvent(
    passData: CreateDealPassData,
    eventData: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord;
  }> {
    const prisma = await this.getPrisma();
    return prisma.$transaction(async (tx) => {
      const createdPass = await tx.dealPassSubscription.create({
        data: {
          teamId: passData.teamId,
          dealId: passData.dealId,
          skuCode: passData.skuCode,
          priceCents: passData.priceCents,
          currency: passData.currency,
          status: passData.status,
          startsAt: passData.startsAt,
          expiresAt: passData.expiresAt,
          annualUpgradeCreditCents: passData.annualUpgradeCreditCents,
          invoiceProviderRef: passData.invoiceProviderRef,
          webhookSignatureHex: passData.webhookSignatureHex,
          idempotencyKey: passData.idempotencyKey,
        },
      });
      const createdEvent = await tx.dealPassUsageEvent.create({
        data: {
          teamId: eventData.teamId,
          passId: createdPass.id,
          actorId: eventData.actorId,
          eventType: eventData.eventType,
          units: eventData.units,
          idempotencyKey: eventData.idempotencyKey,
          eventHash: eventData.eventHash,
          metadataJson: eventData.metadataJson as object,
        },
      });
      return {
        pass: mapPrismaPass(createdPass),
        event: mapPrismaEvent(createdEvent),
      };
    });
  }

  async createUsageEvent(
    eventData: CreateUsageEventData,
  ): Promise<DealPassUsageEventRecord> {
    const prisma = await this.getPrisma();
    const row = await prisma.dealPassUsageEvent.create({
      data: {
        teamId: eventData.teamId,
        passId: eventData.passId,
        actorId: eventData.actorId,
        eventType: eventData.eventType,
        units: eventData.units,
        idempotencyKey: eventData.idempotencyKey,
        eventHash: eventData.eventHash,
        metadataJson: eventData.metadataJson as object,
      },
    });
    return mapPrismaEvent(row);
  }

  async updatePassOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateDealPassData,
    eventData?: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord | null;
  } | null> {
    const prisma = await this.getPrisma();
    return prisma.$transaction(async (tx) => {
      const updated = await tx.dealPassSubscription.updateMany({
        where: { id, teamId, version: expectedVersion, deletedAt: null },
        data: {
          ...(data.status !== undefined ? { status: data.status } : {}),
          ...(data.annualUpgradeCreditCents !== undefined
            ? { annualUpgradeCreditCents: data.annualUpgradeCreditCents }
            : {}),
          ...(data.upgradedToAnnualAt !== undefined
            ? { upgradedToAnnualAt: data.upgradedToAnnualAt }
            : {}),
          ...(data.invoiceProviderRef !== undefined
            ? { invoiceProviderRef: data.invoiceProviderRef }
            : {}),
          ...(data.webhookSignatureHex !== undefined
            ? { webhookSignatureHex: data.webhookSignatureHex }
            : {}),
          ...(data.deletedAt !== undefined
            ? { deletedAt: data.deletedAt }
            : {}),
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        return null;
      }
      const passRow = await tx.dealPassSubscription.findFirst({
        where: { id, teamId },
      });
      if (!passRow) {
        return null;
      }
      let eventRow: DealPassUsageEventRecord | null = null;
      if (eventData) {
        const created = await tx.dealPassUsageEvent.create({
          data: {
            teamId: eventData.teamId,
            passId: passRow.id,
            actorId: eventData.actorId,
            eventType: eventData.eventType,
            units: eventData.units,
            idempotencyKey: eventData.idempotencyKey,
            eventHash: eventData.eventHash,
            metadataJson: eventData.metadataJson as object,
          },
        });
        eventRow = mapPrismaEvent(created);
      }
      return { pass: mapPrismaPass(passRow), event: eventRow };
    });
  }

  async deletePassCascade(teamId: string, id: string): Promise<boolean> {
    const prisma = await this.getPrisma();
    return prisma.$transaction(async (tx) => {
      const existing = await tx.dealPassSubscription.findFirst({
        where: { id, teamId },
        select: { id: true },
      });
      if (!existing) {
        return false;
      }
      await tx.dealPassUsageEvent.deleteMany({
        where: { teamId, passId: id },
      });
      const result = await tx.dealPassSubscription.deleteMany({
        where: { id, teamId },
      });
      return result.count > 0;
    });
  }
}

/**
 * In-memory repository for unit and integration tests ONLY.
 */
export class InMemoryDealPassRepository implements DealPassRepository {
  private readonly passes = new Map<string, DealPassSubscriptionRecord>();
  private readonly events = new Map<string, DealPassUsageEventRecord>();

  async listPassesByTeam(
    teamId: string,
  ): Promise<DealPassSubscriptionRecord[]> {
    return Array.from(this.passes.values())
      .filter((p) => p.teamId === teamId && p.deletedAt === null)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => ({
        ...p,
        startsAt: new Date(p.startsAt),
        expiresAt: new Date(p.expiresAt),
      }));
  }

  async listUsageEventsByTeam(
    teamId: string,
    limit = 100,
  ): Promise<DealPassUsageEventRecord[]> {
    return Array.from(this.events.values())
      .filter((e) => e.teamId === teamId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((e) => ({
        ...e,
        metadataJson: { ...e.metadataJson },
        createdAt: new Date(e.createdAt),
      }));
  }

  async findPassById(
    teamId: string,
    id: string,
  ): Promise<DealPassSubscriptionRecord | null> {
    const pass = this.passes.get(id);
    if (!pass || pass.teamId !== teamId || pass.deletedAt !== null) {
      return null;
    }
    return {
      ...pass,
      startsAt: new Date(pass.startsAt),
      expiresAt: new Date(pass.expiresAt),
    };
  }

  async findPassByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassSubscriptionRecord | null> {
    for (const pass of this.passes.values()) {
      if (
        pass.teamId === teamId &&
        pass.idempotencyKey === idempotencyKey &&
        pass.deletedAt === null
      ) {
        return {
          ...pass,
          startsAt: new Date(pass.startsAt),
          expiresAt: new Date(pass.expiresAt),
        };
      }
    }
    return null;
  }

  async findUsageEventByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<DealPassUsageEventRecord | null> {
    for (const event of this.events.values()) {
      if (event.teamId === teamId && event.idempotencyKey === idempotencyKey) {
        return {
          ...event,
          metadataJson: { ...event.metadataJson },
          createdAt: new Date(event.createdAt),
        };
      }
    }
    return null;
  }

  async createPassWithEvent(
    passData: CreateDealPassData,
    eventData: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord;
  }> {
    const now = new Date();
    const pass: DealPassSubscriptionRecord = {
      id: `dp_${randomUUID()}`,
      teamId: passData.teamId,
      dealId: passData.dealId,
      skuCode: passData.skuCode,
      priceCents: passData.priceCents,
      currency: passData.currency,
      status: passData.status,
      startsAt: new Date(passData.startsAt),
      expiresAt: new Date(passData.expiresAt),
      annualUpgradeCreditCents: passData.annualUpgradeCreditCents,
      upgradedToAnnualAt: null,
      invoiceProviderRef: passData.invoiceProviderRef,
      webhookSignatureHex: passData.webhookSignatureHex,
      idempotencyKey: passData.idempotencyKey,
      version: 1,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.passes.set(pass.id, pass);

    const event: DealPassUsageEventRecord = {
      id: `dpe_${randomUUID()}`,
      teamId: eventData.teamId,
      passId: pass.id,
      actorId: eventData.actorId,
      eventType: eventData.eventType,
      units: eventData.units,
      idempotencyKey: eventData.idempotencyKey,
      eventHash: eventData.eventHash,
      metadataJson: { ...eventData.metadataJson },
      createdAt: now,
    };
    this.events.set(event.id, event);

    return {
      pass: { ...pass },
      event: { ...event, metadataJson: { ...event.metadataJson } },
    };
  }

  async createUsageEvent(
    eventData: CreateUsageEventData,
  ): Promise<DealPassUsageEventRecord> {
    const event: DealPassUsageEventRecord = {
      id: `dpe_${randomUUID()}`,
      teamId: eventData.teamId,
      passId: eventData.passId,
      actorId: eventData.actorId,
      eventType: eventData.eventType,
      units: eventData.units,
      idempotencyKey: eventData.idempotencyKey,
      eventHash: eventData.eventHash,
      metadataJson: { ...eventData.metadataJson },
      createdAt: new Date(),
    };
    this.events.set(event.id, event);
    return { ...event, metadataJson: { ...event.metadataJson } };
  }

  async updatePassOptimistic(
    teamId: string,
    id: string,
    expectedVersion: number,
    data: UpdateDealPassData,
    eventData?: Omit<CreateUsageEventData, "passId">,
  ): Promise<{
    pass: DealPassSubscriptionRecord;
    event: DealPassUsageEventRecord | null;
  } | null> {
    const current = this.passes.get(id);
    if (
      !current ||
      current.teamId !== teamId ||
      current.deletedAt !== null ||
      current.version !== expectedVersion
    ) {
      return null;
    }

    const updated: DealPassSubscriptionRecord = {
      ...current,
      status: data.status ?? current.status,
      annualUpgradeCreditCents:
        data.annualUpgradeCreditCents ?? current.annualUpgradeCreditCents,
      upgradedToAnnualAt:
        data.upgradedToAnnualAt !== undefined
          ? data.upgradedToAnnualAt
          : current.upgradedToAnnualAt,
      invoiceProviderRef:
        data.invoiceProviderRef !== undefined
          ? data.invoiceProviderRef
          : current.invoiceProviderRef,
      webhookSignatureHex:
        data.webhookSignatureHex ?? current.webhookSignatureHex,
      deletedAt:
        data.deletedAt !== undefined ? data.deletedAt : current.deletedAt,
      version: current.version + 1,
      updatedAt: new Date(),
    };
    this.passes.set(id, updated);

    let event: DealPassUsageEventRecord | null = null;
    if (eventData) {
      event = await this.createUsageEvent({ ...eventData, passId: id });
    }
    return { pass: { ...updated }, event };
  }

  async deletePassCascade(teamId: string, id: string): Promise<boolean> {
    const current = this.passes.get(id);
    if (!current || current.teamId !== teamId) {
      return false;
    }
    this.passes.delete(id);
    for (const [eventId, event] of this.events.entries()) {
      if (event.teamId === teamId && event.passId === id) {
        this.events.delete(eventId);
      }
    }
    return true;
  }
}
