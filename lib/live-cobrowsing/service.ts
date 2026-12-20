import {
  createCloudEvent,
  createSseProgressResponse,
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
  type SseProgressFrame,
} from "@/lib/api/v2/docusend-env";
import {
  computeUsageEventHash,
  generateOpaqueId,
  getLiveCobrowsingSigningSecret,
  signSessionState,
} from "./crypto";
import {
  PrismaLiveCobrowsingRepository,
  type LiveCobrowsingRepository,
} from "./repository";
import {
  DEFAULT_LIST_LIMIT,
  LiveCobrowsingError,
  MAX_LIST_LIMIT,
  POINTER_SYNC_SLA_MS,
  type CobrowsingActionItem,
  type CobrowsingTelemetry,
  type CreateSessionInput,
  type DeleteSessionInput,
  type ListSessionsInput,
  type LiveCobrowsingSessionRecord,
  type LiveCobrowsingSessionView,
  type LiveCobrowsingUsageEventRecord,
  type UpdateSessionInput,
} from "./types";

export interface LiveCobrowsingServiceOptions {
  repository?: LiveCobrowsingRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  degradedTenants?: Set<string>;
}

const DEFAULT_TELEMETRY: CobrowsingTelemetry = {
  pointerSlaTargetMs: POINTER_SYNC_SLA_MS,
  lastPointerSlaMet: true,
  maxObservedSyncMs: 0,
  avgSyncMs: 0,
  syncSamples: 0,
  reconnectCount: 0,
};

function parseActionItems(raw: unknown): CobrowsingActionItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is CobrowsingActionItem =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as Record<string, unknown>).id === "string" &&
      typeof (item as Record<string, unknown>).text === "string",
  );
}

function parseTelemetry(raw: unknown): CobrowsingTelemetry {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_TELEMETRY };
  }
  const obj = raw as Record<string, unknown>;
  return {
    pointerSlaTargetMs:
      typeof obj.pointerSlaTargetMs === "number"
        ? obj.pointerSlaTargetMs
        : POINTER_SYNC_SLA_MS,
    lastPointerSlaMet:
      typeof obj.lastPointerSlaMet === "boolean" ? obj.lastPointerSlaMet : true,
    maxObservedSyncMs:
      typeof obj.maxObservedSyncMs === "number" ? obj.maxObservedSyncMs : 0,
    avgSyncMs: typeof obj.avgSyncMs === "number" ? obj.avgSyncMs : 0,
    syncSamples: typeof obj.syncSamples === "number" ? obj.syncSamples : 0,
    reconnectCount:
      typeof obj.reconnectCount === "number" ? obj.reconnectCount : 0,
    lastReconciledAt:
      typeof obj.lastReconciledAt === "string"
        ? obj.lastReconciledAt
        : undefined,
    degradedReason:
      typeof obj.degradedReason === "string" ? obj.degradedReason : undefined,
  };
}

function updateTelemetryForSync(
  current: CobrowsingTelemetry,
  pointerSyncMs: number,
  reconciled: boolean,
  degradedReason?: string,
): CobrowsingTelemetry {
  const nextSamples = current.syncSamples + 1;
  const totalMs = current.avgSyncMs * current.syncSamples + pointerSyncMs;
  const avgSyncMs = Math.round((totalMs / nextSamples) * 100) / 100;
  return {
    pointerSlaTargetMs: POINTER_SYNC_SLA_MS,
    lastPointerSlaMet: pointerSyncMs < POINTER_SYNC_SLA_MS,
    maxObservedSyncMs: Math.max(current.maxObservedSyncMs, pointerSyncMs),
    avgSyncMs,
    syncSamples: nextSamples,
    reconnectCount: reconciled
      ? current.reconnectCount + 1
      : current.reconnectCount,
    lastReconciledAt: reconciled
      ? new Date().toISOString()
      : current.lastReconciledAt,
    degradedReason: degradedReason ?? current.degradedReason,
  };
}

export class LiveCobrowsingService {
  private readonly repository: LiveCobrowsingRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants: Set<string>;

  constructor(options: LiveCobrowsingServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaLiveCobrowsingRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.degradedTenants = options.degradedTenants ?? new Set<string>();
  }

  private assertOperational(teamId: string): void {
    const rateResult = this.rateLimiter.consume(teamId, 1);
    if (!rateResult.allowed) {
      throw new LiveCobrowsingError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for tenant ${teamId}. Retry after ${rateResult.retryAfterSec}s.`,
        {
          retryAfterSec: rateResult.retryAfterSec,
          remaining: rateResult.remaining,
        },
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      this.degradedTenants.add(teamId);
      throw new LiveCobrowsingError(
        503,
        "CIRCUIT_OPEN",
        `Live co-browsing circuit breaker is open for tenant ${teamId}. Service is temporarily degraded.`,
        { degraded: true },
      );
    }
  }

  public isTenantDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) || this.circuitBreaker.isOpen(teamId)
    );
  }

  public markTenantDegraded(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  public recordTenantFailure(teamId: string): boolean {
    const opened = this.circuitBreaker.recordFailure(teamId);
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    return opened;
  }

  public recordTenantSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  private toView(
    record: LiveCobrowsingSessionRecord,
  ): LiveCobrowsingSessionView {
    const secret = getLiveCobrowsingSigningSecret();
    const telemetry = parseTelemetry(record.telemetryJson);
    const signature = signSessionState(
      {
        id: record.id,
        teamId: record.teamId,
        documentId: record.documentId,
        status: record.status,
        currentPage: record.currentPage,
        pointerX: record.pointerX,
        pointerY: record.pointerY,
        reconnectSequence: record.reconnectSequence,
        version: record.version,
      },
      secret,
    );

    return {
      id: record.id,
      teamId: record.teamId,
      dataroomId: record.dataroomId,
      documentId: record.documentId,
      hostUserId: record.hostUserId,
      title: record.title,
      status: record.status,
      currentPage: record.currentPage,
      pointerX: record.pointerX,
      pointerY: record.pointerY,
      pointerSyncMs: record.pointerSyncMs,
      pointerSlaTargetMs: POINTER_SYNC_SLA_MS,
      pointerSlaMet: record.pointerSyncMs < POINTER_SYNC_SLA_MS,
      reconnectSequence: record.reconnectSequence,
      actionItems: parseActionItems(record.actionItemsJson),
      telemetry,
      idempotencyKey: record.idempotencyKey,
      version: record.version,
      signature,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  private async logUsageEvent(params: {
    teamId: string;
    sessionId: string | null;
    actorId: string;
    eventType: string;
    units?: number;
    idempotencyKey: string;
    metadataJson?: Record<string, unknown>;
  }): Promise<LiveCobrowsingUsageEventRecord> {
    const units = params.units ?? 1;
    const metadataJson = params.metadataJson ?? {};
    const eventHash = computeUsageEventHash({
      teamId: params.teamId,
      sessionId: params.sessionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey: params.idempotencyKey,
      metadataJson,
    });
    return this.repository.appendUsageEvent({
      teamId: params.teamId,
      sessionId: params.sessionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey: params.idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  async listSessions(input: ListSessionsInput): Promise<{
    sessions: LiveCobrowsingSessionView[];
    degraded: boolean;
  }> {
    this.assertOperational(input.teamId);
    // Fail-closed signing secret check before returning signed views.
    getLiveCobrowsingSigningSecret();
    const limit = Math.min(
      Math.max(1, input.limit ?? DEFAULT_LIST_LIMIT),
      MAX_LIST_LIMIT,
    );
    try {
      const records = await this.repository.listSessions({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        status: input.status,
        limit,
      });
      this.recordTenantSuccess(input.teamId);
      return {
        sessions: records.map((r) => this.toView(r)),
        degraded: this.isTenantDegraded(input.teamId),
      };
    } catch (error) {
      if (
        error instanceof LiveCobrowsingError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      this.recordTenantFailure(input.teamId);
      throw error;
    }
  }

  async getSession(
    teamId: string,
    sessionId: string,
  ): Promise<LiveCobrowsingSessionView> {
    this.assertOperational(teamId);
    getLiveCobrowsingSigningSecret();
    const record = await this.repository.findSessionById(teamId, sessionId);
    if (!record) {
      throw new LiveCobrowsingError(
        404,
        "SESSION_NOT_FOUND",
        `Live co-browsing session "${sessionId}" not found for tenant.`,
      );
    }
    this.recordTenantSuccess(teamId);
    return this.toView(record);
  }

  async createSession(input: CreateSessionInput): Promise<{
    session: LiveCobrowsingSessionView;
    replayed: boolean;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertOperational(input.teamId);
    getLiveCobrowsingSigningSecret();

    try {
      if (input.idempotencyKey) {
        const existing = await this.repository.findSessionByIdempotencyKey(
          input.teamId,
          input.idempotencyKey,
        );
        if (existing) {
          if (existing.deletedAt !== null) {
            throw new LiveCobrowsingError(
              404,
              "SESSION_DELETED",
              "Session associated with this idempotency key has been deleted.",
            );
          }
          const view = this.toView(existing);
          this.recordTenantSuccess(input.teamId);
          return {
            session: view,
            replayed: true,
            event: this.buildCloudEvent("cobrowsing.session.created", view, {
              replayed: true,
            }),
          };
        }
      }

      const pointerSyncMs = input.pointerSyncMs ?? 25;
      const nowIso = new Date().toISOString();
      const actionItems: CobrowsingActionItem[] = (input.actionItems ?? []).map(
        (item) => ({
          id: generateOpaqueId("act"),
          text: item.text,
          assignee: item.assignee,
          dueDate: item.dueDate,
          loggedAt: nowIso,
          source: item.source ?? "R38_AUTO_LOGGED",
        }),
      );

      const telemetry = updateTelemetryForSync(
        DEFAULT_TELEMETRY,
        pointerSyncMs,
        false,
      );

      const created = await this.repository.createSession({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        documentId: input.documentId,
        hostUserId: input.hostUserId,
        title: input.title,
        status: this.isTenantDegraded(input.teamId) ? "DEGRADED" : "ACTIVE",
        currentPage: input.currentPage ?? 1,
        pointerX: input.pointerX ?? 0,
        pointerY: input.pointerY ?? 0,
        pointerSyncMs,
        reconnectSequence: 0,
        actionItemsJson: actionItems,
        telemetryJson: telemetry,
        idempotencyKey: input.idempotencyKey ?? null,
      });

      await this.logUsageEvent({
        teamId: input.teamId,
        sessionId: created.id,
        actorId: input.hostUserId,
        eventType: "SESSION_CREATED",
        idempotencyKey: input.idempotencyKey
          ? `create:${input.idempotencyKey}`
          : generateOpaqueId("evt_create"),
        metadataJson: {
          dataroomId: created.dataroomId,
          documentId: created.documentId,
          pointerSyncMs,
          actionItemsLogged: actionItems.length,
        },
      });

      const view = this.toView(created);
      this.recordTenantSuccess(input.teamId);
      return {
        session: view,
        replayed: false,
        event: this.buildCloudEvent("cobrowsing.session.created", view),
      };
    } catch (error) {
      if (
        error instanceof LiveCobrowsingError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      this.recordTenantFailure(input.teamId);
      throw error;
    }
  }

  async updateSession(input: UpdateSessionInput): Promise<{
    session: LiveCobrowsingSessionView;
    event: CloudEventEnvelope<Record<string, unknown>>;
    reconciled: boolean;
  }> {
    this.assertOperational(input.teamId);
    getLiveCobrowsingSigningSecret();

    try {
      const existing = await this.repository.findSessionById(
        input.teamId,
        input.sessionId,
      );
      if (!existing) {
        throw new LiveCobrowsingError(
          404,
          "SESSION_NOT_FOUND",
          `Live co-browsing session "${input.sessionId}" not found or deleted.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new LiveCobrowsingError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock mismatch: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        );
      }

      let reconciled = false;
      let nextReconnectSeq = existing.reconnectSequence;
      if (input.reconnectSequence !== undefined) {
        if (input.reconnectSequence <= existing.reconnectSequence) {
          throw new LiveCobrowsingError(
            409,
            "STALE_RECONNECT_SEQUENCE",
            `Reconnect sequence ${input.reconnectSequence} must be greater than current sequence ${existing.reconnectSequence}.`,
            {
              providedSequence: input.reconnectSequence,
              currentSequence: existing.reconnectSequence,
            },
          );
        }
        nextReconnectSeq = input.reconnectSequence;
        reconciled = true;
      }

      const nextActionItems = parseActionItems(existing.actionItemsJson);
      if (input.appendActionItem) {
        nextActionItems.push({
          id: generateOpaqueId("act"),
          text: input.appendActionItem.text,
          assignee: input.appendActionItem.assignee,
          dueDate: input.appendActionItem.dueDate,
          loggedAt: new Date().toISOString(),
          source: input.appendActionItem.source ?? "R38_AUTO_LOGGED",
        });
      }

      const nextPointerSyncMs = input.pointerSyncMs ?? existing.pointerSyncMs;
      const currentTelemetry = parseTelemetry(existing.telemetryJson);
      const nextTelemetry = updateTelemetryForSync(
        currentTelemetry,
        nextPointerSyncMs,
        reconciled,
      );

      const updated = await this.repository.updateSessionOptimistic({
        teamId: input.teamId,
        sessionId: input.sessionId,
        expectedVersion: input.expectedVersion,
        data: {
          title: input.title ?? existing.title,
          status: input.status ?? existing.status,
          currentPage: input.currentPage ?? existing.currentPage,
          pointerX: input.pointerX ?? existing.pointerX,
          pointerY: input.pointerY ?? existing.pointerY,
          pointerSyncMs: nextPointerSyncMs,
          reconnectSequence: nextReconnectSeq,
          actionItemsJson: nextActionItems,
          telemetryJson: nextTelemetry,
        },
      });

      if (!updated) {
        throw new LiveCobrowsingError(
          409,
          "VERSION_CONFLICT",
          `Concurrent update detected for session "${input.sessionId}".`,
          { expectedVersion: input.expectedVersion },
        );
      }

      const eventType = reconciled
        ? "SESSION_RECONCILED"
        : input.appendActionItem
          ? "ACTION_ITEM_LOGGED"
          : "POINTER_SYNCED";

      await this.logUsageEvent({
        teamId: input.teamId,
        sessionId: updated.id,
        actorId: input.actorId,
        eventType,
        idempotencyKey: input.idempotencyKey
          ? `update:${input.idempotencyKey}`
          : generateOpaqueId("evt_update"),
        metadataJson: {
          pointerX: updated.pointerX,
          pointerY: updated.pointerY,
          currentPage: updated.currentPage,
          pointerSyncMs: updated.pointerSyncMs,
          reconnectSequence: updated.reconnectSequence,
          reconciled,
          version: updated.version,
        },
      });

      const view = this.toView(updated);
      this.recordTenantSuccess(input.teamId);
      return {
        session: view,
        reconciled,
        event: this.buildCloudEvent(
          reconciled
            ? "cobrowsing.session.reconciled"
            : "cobrowsing.pointer.synced",
          view,
          { reconciled },
        ),
      };
    } catch (error) {
      if (
        error instanceof LiveCobrowsingError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      this.recordTenantFailure(input.teamId);
      throw error;
    }
  }

  async deleteSession(input: DeleteSessionInput): Promise<{
    deleted: boolean;
    deletedUsageEvents: number;
    sessionId: string;
  }> {
    this.assertOperational(input.teamId);
    try {
      const existing = await this.repository.findSessionById(
        input.teamId,
        input.sessionId,
      );
      if (!existing) {
        throw new LiveCobrowsingError(
          404,
          "SESSION_NOT_FOUND",
          `Live co-browsing session "${input.sessionId}" not found.`,
        );
      }
      if (
        input.expectedVersion !== undefined &&
        existing.version !== input.expectedVersion
      ) {
        throw new LiveCobrowsingError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock mismatch on delete: expected version ${input.expectedVersion}, current is ${existing.version}.`,
        );
      }

      const result = await this.repository.deleteSessionCascade(
        input.teamId,
        input.sessionId,
      );
      this.recordTenantSuccess(input.teamId);
      return {
        deleted: result.deletedSession,
        deletedUsageEvents: result.deletedUsageEvents,
        sessionId: input.sessionId,
      };
    } catch (error) {
      if (
        error instanceof LiveCobrowsingError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      this.recordTenantFailure(input.teamId);
      throw error;
    }
  }

  async listUsageEvents(
    teamId: string,
    sessionId?: string,
    limit = 50,
  ): Promise<LiveCobrowsingUsageEventRecord[]> {
    this.assertOperational(teamId);
    return this.repository.listUsageEvents(teamId, sessionId, limit);
  }

  buildCloudEvent(
    type: string,
    session: LiveCobrowsingSessionView,
    extra: Record<string, unknown> = {},
  ): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: `io.docusend.papermaker.${type}`,
      source: `/teams/${session.teamId}/live-cobrowsing/${session.id}`,
      subject: session.id,
      data: {
        sessionId: session.id,
        teamId: session.teamId,
        dataroomId: session.dataroomId,
        documentId: session.documentId,
        status: session.status,
        currentPage: session.currentPage,
        pointerX: session.pointerX,
        pointerY: session.pointerY,
        pointerSyncMs: session.pointerSyncMs,
        pointerSlaMet: session.pointerSlaMet,
        reconnectSequence: session.reconnectSequence,
        version: session.version,
        signature: session.signature,
        ...extra,
      },
    });
  }

  buildSseResponse(
    sessions: LiveCobrowsingSessionView[],
    status = 200,
  ): Response {
    const frames: SseProgressFrame[] = sessions.map((session) => ({
      event: "cobrowsing.state",
      data: {
        cloudEvent: this.buildCloudEvent("cobrowsing.state.snapshot", session),
      },
    }));
    frames.push({
      event: "cobrowsing.done",
      data: { count: sessions.length, emittedAt: new Date().toISOString() },
    });
    return createSseProgressResponse(frames, status);
  }
}

let defaultServiceInstance: LiveCobrowsingService | null = null;

export function getDefaultLiveCobrowsingService(): LiveCobrowsingService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new LiveCobrowsingService();
  }
  return defaultServiceInstance;
}
