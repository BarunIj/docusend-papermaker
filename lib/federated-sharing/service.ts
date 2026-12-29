import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { computeFederationAuditChecksum } from "./crypto";
import {
  type FederatedSharingRepository,
  PrismaFederatedSharingRepository,
} from "./repository";
import {
  type CreateFederationLinkInput,
  DEFAULT_LOCAL_CAPABILITIES,
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  FederatedSharingError,
  type FederationLinkRecord,
  type FederationLinkStatus,
  HANDSHAKE_SLA_MS,
  type HandshakeEvaluation,
  type ListFederationLinksFilter,
  type UpdateFederationLinkInput,
} from "./types";

export interface FederationEventData {
  featureId: typeof FEATURE_ID;
  action: "created" | "updated" | "deleted";
  linkId: string;
  teamId: string;
  partnerOrgDomain: string;
  status?: FederationLinkStatus;
  version?: number;
  negotiatedCaps?: string[];
  handshakeLatencyMs?: number;
  slaMet?: boolean;
  auditChecksum?: string;
  actorUserId: string;
}

export interface CreateLinkResult {
  record: FederationLinkRecord;
  deduplicated: boolean;
  handshake: HandshakeEvaluation;
  event: CloudEventEnvelope<FederationEventData> | null;
}

export interface UpdateLinkResult {
  record: FederationLinkRecord;
  handshake?: HandshakeEvaluation;
  event: CloudEventEnvelope<FederationEventData>;
}

export interface DeleteLinkResult {
  deleted: true;
  id: string;
  event: CloudEventEnvelope<FederationEventData>;
}

export interface FederatedSharingServiceOptions {
  repository?: FederatedSharingRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  defaultLocalCaps?: readonly string[];
  emitEvent?: (
    event: CloudEventEnvelope<FederationEventData>,
  ) => void | Promise<void>;
}

function normalizeCapabilities(caps: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const cap of caps) {
    const normalized = cap.trim().toLowerCase();
    if (normalized) {
      seen.add(normalized);
    }
  }
  return Array.from(seen).sort();
}

export function negotiateCapabilities(
  localCaps: readonly string[],
  partnerCaps: readonly string[],
  handshakeLatencyMs: number,
): HandshakeEvaluation {
  const normalizedLocal = normalizeCapabilities(localCaps);
  const normalizedPartner = normalizeCapabilities(partnerCaps);
  const localSet = new Set(normalizedLocal);
  const negotiatedCaps = normalizedPartner.filter((cap) => localSet.has(cap));

  if (negotiatedCaps.length === 0) {
    throw new FederatedSharingError(
      400,
      "NO_COMMON_CAPABILITIES",
      "Capability handshake failed: no overlapping capabilities between local and partner organizations.",
      {
        details: {
          localCaps: normalizedLocal,
          partnerCaps: normalizedPartner,
        },
      },
    );
  }

  const slaMet = handshakeLatencyMs < HANDSHAKE_SLA_MS;
  const status: Extract<FederationLinkStatus, "ACTIVE" | "DEGRADED"> = slaMet
    ? "ACTIVE"
    : "DEGRADED";

  return {
    localCaps: normalizedLocal,
    partnerCaps: normalizedPartner,
    negotiatedCaps,
    handshakeLatencyMs,
    slaMet,
    status,
  };
}

export class FederatedSharingService {
  private readonly repository: FederatedSharingRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly defaultLocalCaps: readonly string[];
  private readonly emitEvent?: (
    event: CloudEventEnvelope<FederationEventData>,
  ) => void | Promise<void>;

  constructor(options: FederatedSharingServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaFederatedSharingRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.defaultLocalCaps =
      options.defaultLocalCaps ?? DEFAULT_LOCAL_CAPABILITIES;
    this.emitEvent = options.emitEvent;
  }

  private enforceResilienceGuards(teamId: string): void {
    const rateCheck = this.rateLimiter.consume(teamId);
    if (!rateCheck.allowed) {
      throw new FederatedSharingError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new FederatedSharingError(
        503,
        "CIRCUIT_OPEN",
        `Service temporarily unavailable: circuit breaker open for team ${teamId}.`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (!(error instanceof FederatedSharingError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  private async publishEvent(
    subject: string,
    data: FederationEventData,
  ): Promise<CloudEventEnvelope<FederationEventData>> {
    const event = createCloudEvent<FederationEventData>({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject,
      data,
    });
    if (this.emitEvent) {
      await this.emitEvent(event);
    }
    return event;
  }

  async listLinks(
    filter: ListFederationLinksFilter,
  ): Promise<FederationLinkRecord[]> {
    this.enforceResilienceGuards(filter.teamId);
    return this.runWithCircuitBreaker(filter.teamId, async () =>
      this.repository.listByTeam(filter),
    );
  }

  async createLink(
    input: CreateFederationLinkInput,
    actorUserId: string,
  ): Promise<CreateLinkResult> {
    this.enforceResilienceGuards(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );

    if (existing) {
      if (existing.teamId !== input.teamId) {
        throw new FederatedSharingError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Forbidden: cross-tenant federation link access denied.",
        );
      }
      const slaMet = existing.handshakeLatencyMs < HANDSHAKE_SLA_MS;
      return {
        record: existing,
        deduplicated: true,
        handshake: {
          localCaps: normalizeCapabilities(
            input.localCaps ?? this.defaultLocalCaps,
          ),
          partnerCaps: normalizeCapabilities(input.partnerCaps),
          negotiatedCaps: existing.negotiatedCaps,
          handshakeLatencyMs: existing.handshakeLatencyMs,
          slaMet,
          status: slaMet ? "ACTIVE" : "DEGRADED",
        },
        event: null,
      };
    }

    const handshakeLatencyMs = input.handshakeLatencyMs ?? 24;
    const handshake = negotiateCapabilities(
      input.localCaps ?? this.defaultLocalCaps,
      input.partnerCaps,
      handshakeLatencyMs,
    );

    const payloadJson = input.payloadJson ?? {};
    const version = 1;
    const auditChecksum = computeFederationAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        partnerOrgDomain: input.partnerOrgDomain,
        negotiatedCaps: handshake.negotiatedCaps,
        handshakeLatencyMs: handshake.handshakeLatencyMs,
        status: handshake.status,
        version,
        payloadJson,
        createdByUserId: actorUserId,
      },
      this.signingSecret,
    );

    const record = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        partnerOrgDomain: input.partnerOrgDomain,
        negotiatedCaps: handshake.negotiatedCaps,
        handshakeLatencyMs: handshake.handshakeLatencyMs,
        status: handshake.status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      }),
    );

    const event = await this.publishEvent(
      `team/${record.teamId}/federation-link/${record.id}`,
      {
        featureId: FEATURE_ID,
        action: "created",
        linkId: record.id,
        teamId: record.teamId,
        partnerOrgDomain: record.partnerOrgDomain,
        status: record.status,
        version: record.version,
        negotiatedCaps: record.negotiatedCaps,
        handshakeLatencyMs: record.handshakeLatencyMs,
        slaMet: handshake.slaMet,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    );

    return {
      record,
      deduplicated: false,
      handshake,
      event,
    };
  }

  async updateLink(
    input: UpdateFederationLinkInput,
    actorUserId: string,
  ): Promise<UpdateLinkResult> {
    this.enforceResilienceGuards(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );

    if (!existing || existing.teamId !== input.teamId) {
      throw new FederatedSharingError(
        404,
        "NOT_FOUND",
        "Federation link not found for this team.",
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new FederatedSharingError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
        {
          details: {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    let negotiatedCaps = existing.negotiatedCaps;
    const handshakeLatencyMs =
      input.handshakeLatencyMs ?? existing.handshakeLatencyMs;
    let handshake: HandshakeEvaluation | undefined;

    if (input.partnerCaps !== undefined || input.localCaps !== undefined) {
      handshake = negotiateCapabilities(
        input.localCaps ?? this.defaultLocalCaps,
        input.partnerCaps ?? existing.negotiatedCaps,
        handshakeLatencyMs,
      );
      negotiatedCaps = handshake.negotiatedCaps;
    }

    let nextStatus: FederationLinkStatus = input.status ?? existing.status;
    if (
      input.status === undefined &&
      input.handshakeLatencyMs !== undefined &&
      (existing.status === "ACTIVE" || existing.status === "DEGRADED")
    ) {
      nextStatus =
        handshakeLatencyMs < HANDSHAKE_SLA_MS ? "ACTIVE" : "DEGRADED";
    }

    const nextPayloadJson = input.payloadJson ?? existing.payloadJson;
    const nextVersion = existing.version + 1;
    const auditChecksum = computeFederationAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        partnerOrgDomain: existing.partnerOrgDomain,
        negotiatedCaps,
        handshakeLatencyMs,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayloadJson,
        createdByUserId: existing.createdByUserId,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithOptimisticLock({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        data: {
          negotiatedCaps,
          handshakeLatencyMs,
          status: nextStatus,
          version: nextVersion,
          auditChecksum,
          payloadJson: nextPayloadJson,
        },
      }),
    );

    if (!updated) {
      throw new FederatedSharingError(
        409,
        "VERSION_CONFLICT",
        "Optimistic locking conflict while updating federation link.",
      );
    }

    const event = await this.publishEvent(
      `team/${updated.teamId}/federation-link/${updated.id}`,
      {
        featureId: FEATURE_ID,
        action: "updated",
        linkId: updated.id,
        teamId: updated.teamId,
        partnerOrgDomain: updated.partnerOrgDomain,
        status: updated.status,
        version: updated.version,
        negotiatedCaps: updated.negotiatedCaps,
        handshakeLatencyMs: updated.handshakeLatencyMs,
        slaMet: updated.handshakeLatencyMs < HANDSHAKE_SLA_MS,
        auditChecksum: updated.auditChecksum,
        actorUserId,
      },
    );

    return { record: updated, handshake, event };
  }

  async deleteLink(
    teamId: string,
    id: string,
    actorUserId: string,
  ): Promise<DeleteLinkResult> {
    this.enforceResilienceGuards(teamId);

    const existing = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );

    if (!existing || existing.teamId !== teamId) {
      throw new FederatedSharingError(
        404,
        "NOT_FOUND",
        "Federation link not found for this team.",
      );
    }

    const deleted = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.delete(teamId, id),
    );

    if (!deleted) {
      throw new FederatedSharingError(
        404,
        "NOT_FOUND",
        "Federation link not found for this team.",
      );
    }

    const event = await this.publishEvent(
      `team/${existing.teamId}/federation-link/${existing.id}`,
      {
        featureId: FEATURE_ID,
        action: "deleted",
        linkId: existing.id,
        teamId: existing.teamId,
        partnerOrgDomain: existing.partnerOrgDomain,
        status: existing.status,
        version: existing.version,
        actorUserId,
      },
    );

    return { deleted: true, id: existing.id, event };
  }
}
