import type {
  AuthzedIncidentStatus,
  AuthzedOutboxEventRecord,
  AuthzedReliabilityIncidentRecord,
  AuthzedReliabilityIncidentWithOutbox,
  IsolationDecision,
} from "./types";

export interface CreateIncidentPersistenceInput {
  teamId: string;
  idempotencyKey: string;
  zedToken: string;
  objectType: string;
  objectId: string;
  subjectId: string;
  relation: string;
  isolationDecision: IsolationDecision;
  status: AuthzedIncidentStatus;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  outboxEvent: {
    eventType: string;
    payloadJson: Record<string, unknown>;
  };
}

export interface UpdateIncidentPersistenceInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  zedToken?: string;
  isolationDecision?: IsolationDecision;
  status?: AuthzedIncidentStatus;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
  outboxEvent: {
    eventType: string;
    payloadJson: Record<string, unknown>;
  };
}

export interface ListIncidentsPersistenceOptions {
  status?: AuthzedIncidentStatus;
  objectType?: string;
  subjectId?: string;
  limit: number;
  cursor?: string;
}

export interface OptimisticUpdateResult {
  status: "UPDATED" | "NOT_FOUND" | "CONFLICT";
  incident?: AuthzedReliabilityIncidentWithOutbox;
  currentVersion?: number;
}

export interface CascadeDeleteResult {
  deleted: boolean;
  deletedOutboxCount: number;
  deletedIncident?: AuthzedReliabilityIncidentRecord;
}

export interface AuthzedRebacRepository {
  createIncidentWithOutbox(
    input: CreateIncidentPersistenceInput,
  ): Promise<AuthzedReliabilityIncidentWithOutbox>;
  findById(
    teamId: string,
    id: string,
  ): Promise<AuthzedReliabilityIncidentWithOutbox | null>;
  findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AuthzedReliabilityIncidentWithOutbox | null>;
  listByTeam(
    teamId: string,
    options: ListIncidentsPersistenceOptions,
  ): Promise<AuthzedReliabilityIncidentWithOutbox[]>;
  updateWithOptimisticLock(
    input: UpdateIncidentPersistenceInput,
  ): Promise<OptimisticUpdateResult>;
  deleteCascade(teamId: string, id: string): Promise<CascadeDeleteResult>;
  listPendingOutboxEvents(
    teamId: string,
    limit: number,
  ): Promise<AuthzedOutboxEventRecord[]>;
  markOutboxDelivered(
    teamId: string,
    eventIds: string[],
    deliveredAt: Date,
  ): Promise<number>;
  listOutboxEventsForIncident(
    teamId: string,
    incidentId: string,
  ): Promise<AuthzedOutboxEventRecord[]>;
}

export interface AuthzedIncidentDelegate {
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  findFirst(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  findUnique(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

export interface AuthzedOutboxDelegate {
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  count(args: Record<string, unknown>): Promise<number>;
}

export interface AuthzedPrismaLike {
  authzedReliabilityIncident: AuthzedIncidentDelegate;
  authzedOutboxEvent: AuthzedOutboxDelegate;
  $transaction?: <T>(fn: (tx: AuthzedPrismaLike) => Promise<T>) => Promise<T>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    return new Date(value);
  }
  return new Date();
}

function mapOutboxRecord(
  raw: Record<string, unknown>,
): AuthzedOutboxEventRecord {
  return {
    id: String(raw.id),
    incidentId: String(raw.incidentId),
    teamId: String(raw.teamId),
    eventType: String(raw.eventType),
    payloadJson: asRecord(raw.payloadJson),
    deliveredAt: raw.deliveredAt ? toDate(raw.deliveredAt) : null,
    createdAt: toDate(raw.createdAt),
  };
}

function mapIncidentRecord(
  raw: Record<string, unknown>,
): AuthzedReliabilityIncidentRecord {
  return {
    id: String(raw.id),
    teamId: String(raw.teamId),
    idempotencyKey: String(raw.idempotencyKey),
    zedToken: String(raw.zedToken),
    objectType: String(raw.objectType),
    objectId: String(raw.objectId),
    subjectId: String(raw.subjectId),
    relation: String(raw.relation),
    isolationDecision: String(raw.isolationDecision) as IsolationDecision,
    status: String(raw.status) as AuthzedIncidentStatus,
    version: Number(raw.version ?? 1),
    auditChecksum: String(raw.auditChecksum),
    payloadJson: asRecord(raw.payloadJson),
    createdByUserId: String(raw.createdByUserId),
    createdAt: toDate(raw.createdAt),
    updatedAt: toDate(raw.updatedAt),
  };
}

function mapIncidentWithOutbox(
  raw: Record<string, unknown>,
  explicitOutbox?: AuthzedOutboxEventRecord[],
): AuthzedReliabilityIncidentWithOutbox {
  const base = mapIncidentRecord(raw);
  const rawOutbox = Array.isArray(raw.outboxEvents)
    ? raw.outboxEvents.map((item) => mapOutboxRecord(asRecord(item)))
    : [];
  return {
    ...base,
    outboxEvents: explicitOutbox ?? rawOutbox,
  };
}

export class PrismaAuthzedRebacRepository implements AuthzedRebacRepository {
  private cachedClient?: AuthzedPrismaLike;

  constructor(private readonly injectedClient?: AuthzedPrismaLike) {}

  private async getClient(): Promise<AuthzedPrismaLike> {
    if (this.injectedClient) {
      return this.injectedClient;
    }
    if (!this.cachedClient) {
      const mod = await import("@/lib/prisma");
      const client = (mod.default ?? mod) as unknown as AuthzedPrismaLike;
      if (
        !client ||
        !client.authzedReliabilityIncident ||
        !client.authzedOutboxEvent
      ) {
        throw new Error(
          "Prisma client is missing authzedReliabilityIncident or authzedOutboxEvent delegates. Run prisma generate.",
        );
      }
      this.cachedClient = client;
    }
    return this.cachedClient;
  }

  private async runInTransaction<T>(
    fn: (tx: AuthzedPrismaLike) => Promise<T>,
  ): Promise<T> {
    const client = await this.getClient();
    if (typeof client.$transaction === "function") {
      return client.$transaction(fn);
    }
    return fn(client);
  }

  async createIncidentWithOutbox(
    input: CreateIncidentPersistenceInput,
  ): Promise<AuthzedReliabilityIncidentWithOutbox> {
    return this.runInTransaction(async (tx) => {
      const created = await tx.authzedReliabilityIncident.create({
        data: {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          zedToken: input.zedToken,
          objectType: input.objectType,
          objectId: input.objectId,
          subjectId: input.subjectId,
          relation: input.relation,
          isolationDecision: input.isolationDecision,
          status: input.status,
          version: 1,
          auditChecksum: input.auditChecksum,
          payloadJson: input.payloadJson,
          createdByUserId: input.createdByUserId,
        },
      });
      const incidentId = String(created.id);
      const outbox = await tx.authzedOutboxEvent.create({
        data: {
          incidentId,
          teamId: input.teamId,
          eventType: input.outboxEvent.eventType,
          payloadJson: {
            ...input.outboxEvent.payloadJson,
            incidentId,
          },
        },
      });
      return mapIncidentWithOutbox(created, [mapOutboxRecord(outbox)]);
    });
  }

  async findById(
    teamId: string,
    id: string,
  ): Promise<AuthzedReliabilityIncidentWithOutbox | null> {
    const client = await this.getClient();
    const row = await client.authzedReliabilityIncident.findFirst({
      where: { id, teamId },
      include: { outboxEvents: { orderBy: { createdAt: "asc" } } },
    });
    if (!row) return null;
    if (!Array.isArray(row.outboxEvents)) {
      const outbox = await this.listOutboxEventsForIncident(teamId, id);
      return mapIncidentWithOutbox(row, outbox);
    }
    return mapIncidentWithOutbox(row);
  }

  async findByIdempotencyKey(
    teamId: string,
    idempotencyKey: string,
  ): Promise<AuthzedReliabilityIncidentWithOutbox | null> {
    const client = await this.getClient();
    const row = await client.authzedReliabilityIncident.findUnique({
      where: {
        teamId_idempotencyKey: {
          teamId,
          idempotencyKey,
        },
      },
      include: { outboxEvents: { orderBy: { createdAt: "asc" } } },
    });
    if (!row) return null;
    if (!Array.isArray(row.outboxEvents)) {
      const outbox = await this.listOutboxEventsForIncident(
        teamId,
        String(row.id),
      );
      return mapIncidentWithOutbox(row, outbox);
    }
    return mapIncidentWithOutbox(row);
  }

  async listByTeam(
    teamId: string,
    options: ListIncidentsPersistenceOptions,
  ): Promise<AuthzedReliabilityIncidentWithOutbox[]> {
    const client = await this.getClient();
    const where: Record<string, unknown> = { teamId };
    if (options.status) where.status = options.status;
    if (options.objectType) where.objectType = options.objectType;
    if (options.subjectId) where.subjectId = options.subjectId;

    const query: Record<string, unknown> = {
      where,
      orderBy: { createdAt: "desc" },
      take: options.limit,
      include: { outboxEvents: { orderBy: { createdAt: "asc" } } },
    };
    if (options.cursor) {
      query.cursor = { id: options.cursor };
      query.skip = 1;
    }

    const rows = await client.authzedReliabilityIncident.findMany(query);
    return rows.map((row) => mapIncidentWithOutbox(row));
  }

  async updateWithOptimisticLock(
    input: UpdateIncidentPersistenceInput,
  ): Promise<OptimisticUpdateResult> {
    return this.runInTransaction(async (tx) => {
      const data: Record<string, unknown> = {
        auditChecksum: input.auditChecksum,
        version: { increment: 1 },
      };
      if (input.zedToken !== undefined) data.zedToken = input.zedToken;
      if (input.isolationDecision !== undefined) {
        data.isolationDecision = input.isolationDecision;
      }
      if (input.status !== undefined) data.status = input.status;
      if (input.payloadJson !== undefined) data.payloadJson = input.payloadJson;

      const updated = await tx.authzedReliabilityIncident.updateMany({
        where: {
          id: input.id,
          teamId: input.teamId,
          version: input.expectedVersion,
        },
        data,
      });

      if (updated.count === 0) {
        const existing = await tx.authzedReliabilityIncident.findFirst({
          where: { id: input.id, teamId: input.teamId },
        });
        if (!existing) {
          return { status: "NOT_FOUND" };
        }
        return {
          status: "CONFLICT",
          currentVersion: Number(existing.version ?? 1),
        };
      }

      await tx.authzedOutboxEvent.create({
        data: {
          incidentId: input.id,
          teamId: input.teamId,
          eventType: input.outboxEvent.eventType,
          payloadJson: input.outboxEvent.payloadJson,
        },
      });

      const refreshed = await tx.authzedReliabilityIncident.findFirst({
        where: { id: input.id, teamId: input.teamId },
        include: { outboxEvents: { orderBy: { createdAt: "asc" } } },
      });

      if (!refreshed) {
        return { status: "NOT_FOUND" };
      }

      const outbox = Array.isArray(refreshed.outboxEvents)
        ? refreshed.outboxEvents.map((e) => mapOutboxRecord(asRecord(e)))
        : (
            await tx.authzedOutboxEvent.findMany({
              where: { teamId: input.teamId, incidentId: input.id },
              orderBy: { createdAt: "asc" },
            })
          ).map((e) => mapOutboxRecord(e));

      return {
        status: "UPDATED",
        incident: mapIncidentWithOutbox(refreshed, outbox),
      };
    });
  }

  async deleteCascade(
    teamId: string,
    id: string,
  ): Promise<CascadeDeleteResult> {
    return this.runInTransaction(async (tx) => {
      const existing = await tx.authzedReliabilityIncident.findFirst({
        where: { id, teamId },
      });
      if (!existing) {
        return { deleted: false, deletedOutboxCount: 0 };
      }

      const deletedOutbox = await tx.authzedOutboxEvent.deleteMany({
        where: { incidentId: id, teamId },
      });

      const deletedIncident = await tx.authzedReliabilityIncident.deleteMany({
        where: { id, teamId },
      });

      return {
        deleted: deletedIncident.count > 0,
        deletedOutboxCount: deletedOutbox.count,
        deletedIncident: mapIncidentRecord(existing),
      };
    });
  }

  async listPendingOutboxEvents(
    teamId: string,
    limit: number,
  ): Promise<AuthzedOutboxEventRecord[]> {
    const client = await this.getClient();
    const rows = await client.authzedOutboxEvent.findMany({
      where: {
        teamId,
        deliveredAt: null,
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
    return rows.map((row) => mapOutboxRecord(row));
  }

  async markOutboxDelivered(
    teamId: string,
    eventIds: string[],
    deliveredAt: Date,
  ): Promise<number> {
    if (eventIds.length === 0) return 0;
    const client = await this.getClient();
    const result = await client.authzedOutboxEvent.updateMany({
      where: {
        teamId,
        id: { in: eventIds },
        deliveredAt: null,
      },
      data: {
        deliveredAt,
      },
    });
    return result.count;
  }

  async listOutboxEventsForIncident(
    teamId: string,
    incidentId: string,
  ): Promise<AuthzedOutboxEventRecord[]> {
    const client = await this.getClient();
    const rows = await client.authzedOutboxEvent.findMany({
      where: { teamId, incidentId },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => mapOutboxRecord(row));
  }
}
