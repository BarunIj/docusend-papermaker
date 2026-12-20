import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  buildCrmSyncCloudEvent,
  computeCanonicalEmailHash,
  computeEventHashHex,
  computePayloadDigestHex,
  filterAllowedPiiFields,
  generateOpaqueId,
  maskEmailAddress,
  resolveCrmDealSyncSecret,
  verifyWebhookSignatureHex,
} from "./crypto";
import { PrismaCrmDealSyncRepository } from "./repository";
import {
  CrmDealSyncError,
  type CrmDealSyncRecordDTO,
  type CrmDealSyncRepository,
  type CrmDealSyncUsageEventDTO,
  type CrmProvider,
  type DealHealthNote,
  type SyncDirection,
  type SyncStatus,
} from "./types";

export interface UpsertSyncCommand {
  teamId: string;
  actorId: string;
  provider?: CrmProvider;
  dealId: string;
  contactEmail: string;
  dealStage: string;
  syncDirection?: SyncDirection;
  piiFields?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface UpdateSyncCommand {
  teamId: string;
  actorId: string;
  id: string;
  expectedVersion: number;
  dealStage?: string;
  syncDirection?: SyncDirection;
  status?: SyncStatus;
  piiFields?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface WebhookSyncCommand {
  teamId: string;
  actorId: string;
  rawBody: string;
  signatureHeader: string;
  provider?: CrmProvider;
  dealId: string;
  contactEmail: string;
  dealStage: string;
  piiFields?: Record<string, unknown>;
  idempotencyKey?: string;
}

export interface SyncMutationResult {
  record: CrmDealSyncRecordDTO;
  deduplicated: boolean;
  redactedFields: string[];
  degraded: boolean;
  cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
  usageEvent: CrmDealSyncUsageEventDTO;
}

export interface CrmDealSyncServiceOptions {
  repository?: CrmDealSyncRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
}

const DEFAULT_DEGRADED_STAGES = new Set(["CLOSED_LOST", "STALLED", "ON_HOLD"]);

export class CrmDealSyncService {
  private readonly repo: CrmDealSyncRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();
  private readonly now: () => number;

  constructor(options: CrmDealSyncServiceOptions = {}) {
    this.repo = options.repository ?? new PrismaCrmDealSyncRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
  }

  private assertSecretConfigured(): string {
    return resolveCrmDealSyncSecret();
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new CrmDealSyncError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for tenant ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private enforceCircuitBreaker(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      this.degradedTenants.add(teamId);
      throw new CrmDealSyncError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `CRM sync circuit breaker is open for tenant ${teamId}.`,
        15,
      );
    }
  }

  public recordTenantFailure(teamId: string): boolean {
    const opened = this.circuitBreaker.recordFailure(teamId, this.now());
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    return opened;
  }

  public recordTenantSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  public isTenantDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) ||
      this.circuitBreaker.isOpen(teamId, this.now())
    );
  }

  private evaluateR38DealHealthNotes(params: {
    dealStage: string;
    redactedFields: string[];
    deduplicated: boolean;
    degraded: boolean;
  }): DealHealthNote[] {
    const recordedAt = new Date(this.now()).toISOString();
    const notes: DealHealthNote[] = [];
    const normalizedStage = params.dealStage.trim().toUpperCase();

    if (DEFAULT_DEGRADED_STAGES.has(normalizedStage)) {
      notes.push({
        code: "R38_DEAL_AT_RISK",
        rule: "R38",
        severity: "WARNING",
        message: `Deal stage "${params.dealStage}" flagged for proactive follow-up.`,
        recordedAt,
      });
    } else if (
      normalizedStage === "CONTRACT_SENT" ||
      normalizedStage === "NEGOTIATION"
    ) {
      notes.push({
        code: "R38_ACTIVE_PIPELINE",
        rule: "R38",
        severity: "INFO",
        message: `Deal stage "${params.dealStage}" is actively progressing in DocuSend pipeline.`,
        recordedAt,
      });
    } else {
      notes.push({
        code: "R38_HEALTH_OK",
        rule: "R38",
        severity: "INFO",
        message: `Deal health check passed for stage "${params.dealStage}".`,
        recordedAt,
      });
    }

    if (params.redactedFields.length > 0) {
      notes.push({
        code: "R38_PII_FIELDS_REDACTED",
        rule: "R38",
        severity: "WARNING",
        message: `Redacted non-allowlisted PII fields: ${params.redactedFields.join(", ")}.`,
        recordedAt,
      });
    }

    if (params.deduplicated) {
      notes.push({
        code: "R38_CONTACT_DEDUPLICATED",
        rule: "R38",
        severity: "INFO",
        message:
          "Matched existing canonical contact email hash for this deal and updated in place.",
        recordedAt,
      });
    }

    if (params.degraded) {
      notes.push({
        code: "R38_DEGRADED_MODE",
        rule: "R38",
        severity: "CRITICAL",
        message:
          "Tenant is operating in degraded sync mode due to recent upstream failures.",
        recordedAt,
      });
    }

    return notes;
  }

  async listRecords(params: {
    teamId: string;
    provider?: CrmProvider;
    status?: SyncStatus;
    dealId?: string;
    limit?: number;
  }): Promise<{
    records: CrmDealSyncRecordDTO[];
    degraded: boolean;
  }> {
    this.enforceRateLimit(params.teamId);
    const records = await this.repo.listByTeam({
      teamId: params.teamId,
      provider: params.provider,
      status: params.status,
      dealId: params.dealId,
      includeDeleted: false,
      limit: params.limit,
    });
    return {
      records,
      degraded: this.isTenantDegraded(params.teamId),
    };
  }

  async listUsageEvents(
    teamId: string,
    syncRecordId?: string,
  ): Promise<CrmDealSyncUsageEventDTO[]> {
    return this.repo.listUsageEvents(teamId, syncRecordId);
  }

  async upsertDealContactSync(
    command: UpsertSyncCommand,
  ): Promise<SyncMutationResult> {
    this.assertSecretConfigured();
    this.enforceRateLimit(command.teamId);
    this.enforceCircuitBreaker(command.teamId);

    const provider: CrmProvider = command.provider ?? "TWENTY_CRM";
    const syncDirection: SyncDirection =
      command.syncDirection ?? "BIDIRECTIONAL";
    const canonicalEmailHash = computeCanonicalEmailHash(command.contactEmail);
    const contactEmailMasked = maskEmailAddress(command.contactEmail);
    const { mapped: piiMappingJson, redactedKeys: redactedFields } =
      filterAllowedPiiFields(command.piiFields);

    const idempotencyKey = command.idempotencyKey?.trim() || null;

    try {
      if (idempotencyKey) {
        const existingByKey = await this.repo.findByIdempotencyKey(
          command.teamId,
          idempotencyKey,
        );
        if (existingByKey) {
          if (existingByKey.deletedAt !== null) {
            throw new CrmDealSyncError(
              409,
              "RECORD_DELETED",
              "Sync record associated with this Idempotency-Key was deleted and cannot be resurrected.",
            );
          }
          const cloudEvent = buildCrmSyncCloudEvent({
            type: "com.docusend.crm.deal_sync.idempotent_replay",
            teamId: command.teamId,
            subject: `deal/${existingByKey.dealId}`,
            data: {
              syncRecordId: existingByKey.id,
              dealId: existingByKey.dealId,
              dealStage: existingByKey.dealStage,
              canonicalEmailHash: existingByKey.canonicalEmailHash,
              contactEmailMasked: existingByKey.contactEmailMasked,
              deduplicated: true,
              version: existingByKey.version,
            },
          });
          const usageMetadata = {
            dealId: existingByKey.dealId,
            provider: existingByKey.provider,
            idempotentReplay: true,
          };
          const usageEvent = await this.repo.appendUsageEvent({
            teamId: command.teamId,
            syncRecordId: existingByKey.id,
            actorId: command.actorId,
            eventType: "CRM_SYNC_IDEMPOTENT_REPLAY",
            units: 0,
            idempotencyKey: `replay:${idempotencyKey}`,
            eventHash: computeEventHashHex({
              teamId: command.teamId,
              actorId: command.actorId,
              eventType: "CRM_SYNC_IDEMPOTENT_REPLAY",
              idempotencyKey: `replay:${idempotencyKey}`,
              syncRecordId: existingByKey.id,
              units: 0,
              metadataJson: usageMetadata,
            }),
            metadataJson: usageMetadata,
          });
          this.recordTenantSuccess(command.teamId);
          return {
            record: existingByKey,
            deduplicated: true,
            redactedFields,
            degraded: false,
            cloudEvent,
            usageEvent,
          };
        }
      }

      const existingCanonical = await this.repo.findByCanonicalDeal(
        command.teamId,
        canonicalEmailHash,
        command.dealId,
      );

      if (existingCanonical && existingCanonical.deletedAt !== null) {
        throw new CrmDealSyncError(
          409,
          "RECORD_DELETED",
          "This contact/deal sync record was deleted and cannot be resurrected.",
        );
      }

      const degraded = this.isTenantDegraded(command.teamId);
      const deduplicated = existingCanonical !== null;
      const healthNotesJson = this.evaluateR38DealHealthNotes({
        dealStage: command.dealStage,
        redactedFields,
        deduplicated,
        degraded,
      });

      const payloadDigestHex = computePayloadDigestHex({
        teamId: command.teamId,
        provider,
        dealId: command.dealId,
        canonicalEmailHash,
        dealStage: command.dealStage,
        syncDirection,
        piiMappingJson,
      });

      const record = existingCanonical
        ? await this.repo.updateByIdOptimistic({
            teamId: command.teamId,
            id: existingCanonical.id,
            expectedVersion: existingCanonical.version,
            dealStage: command.dealStage,
            syncDirection,
            status: degraded ? "DEGRADED" : "SYNCED",
            piiMappingJson,
            healthNotesJson,
            payloadDigestHex,
          })
        : await this.repo.create({
            teamId: command.teamId,
            provider,
            dealId: command.dealId,
            canonicalEmailHash,
            contactEmailMasked,
            dealStage: command.dealStage,
            syncDirection,
            status: degraded ? "DEGRADED" : "SYNCED",
            piiMappingJson,
            healthNotesJson,
            payloadDigestHex,
            idempotencyKey,
          });

      const eventType = deduplicated
        ? "CRM_SYNC_DEDUPLICATED_UPSERT"
        : "CRM_SYNC_CREATED";
      const usageKey =
        idempotencyKey ?? `${eventType}:${record.id}:v${record.version}`;
      const usageMetadata = {
        dealId: record.dealId,
        provider: record.provider,
        dealStage: record.dealStage,
        deduplicated,
        redactedFieldsCount: redactedFields.length,
        version: record.version,
      };
      const usageEvent = await this.repo.appendUsageEvent({
        teamId: command.teamId,
        syncRecordId: record.id,
        actorId: command.actorId,
        eventType,
        units: 1,
        idempotencyKey: usageKey,
        eventHash: computeEventHashHex({
          teamId: command.teamId,
          actorId: command.actorId,
          eventType,
          idempotencyKey: usageKey,
          syncRecordId: record.id,
          units: 1,
          metadataJson: usageMetadata,
        }),
        metadataJson: usageMetadata,
      });

      const cloudEvent = buildCrmSyncCloudEvent({
        type: deduplicated
          ? "com.docusend.crm.deal_sync.deduplicated"
          : "com.docusend.crm.deal_sync.created",
        teamId: command.teamId,
        subject: `deal/${record.dealId}`,
        data: {
          syncRecordId: record.id,
          dealId: record.dealId,
          provider: record.provider,
          dealStage: record.dealStage,
          canonicalEmailHash: record.canonicalEmailHash,
          contactEmailMasked: record.contactEmailMasked,
          deduplicated,
          redactedFields,
          version: record.version,
          payloadDigestHex: record.payloadDigestHex,
        },
      });

      this.recordTenantSuccess(command.teamId);
      return {
        record,
        deduplicated,
        redactedFields,
        degraded,
        cloudEvent,
        usageEvent,
      };
    } catch (error) {
      if (!(error instanceof CrmDealSyncError)) {
        this.recordTenantFailure(command.teamId);
      }
      throw error;
    }
  }

  async updateDealContactSync(
    command: UpdateSyncCommand,
  ): Promise<SyncMutationResult> {
    this.assertSecretConfigured();
    this.enforceRateLimit(command.teamId);
    this.enforceCircuitBreaker(command.teamId);

    const { mapped: filteredPii, redactedKeys: redactedFields } =
      filterAllowedPiiFields(command.piiFields);

    const existing = await this.repo.findById(command.teamId, command.id);
    if (!existing || existing.deletedAt !== null) {
      throw new CrmDealSyncError(
        404,
        "SYNC_RECORD_NOT_FOUND",
        "CRM deal sync record not found or has been deleted.",
      );
    }

    const nextStage = command.dealStage ?? existing.dealStage;
    const nextDirection = command.syncDirection ?? existing.syncDirection;
    const nextStatus = command.status ?? existing.status;
    const nextPii = command.piiFields ? filteredPii : existing.piiMappingJson;
    const degraded = this.isTenantDegraded(command.teamId);
    const healthNotesJson = this.evaluateR38DealHealthNotes({
      dealStage: nextStage,
      redactedFields,
      deduplicated: false,
      degraded,
    });
    const payloadDigestHex = computePayloadDigestHex({
      teamId: command.teamId,
      provider: existing.provider,
      dealId: existing.dealId,
      canonicalEmailHash: existing.canonicalEmailHash,
      dealStage: nextStage,
      syncDirection: nextDirection,
      piiMappingJson: nextPii,
    });

    const record = await this.repo.updateByIdOptimistic({
      teamId: command.teamId,
      id: command.id,
      expectedVersion: command.expectedVersion,
      dealStage: nextStage,
      syncDirection: nextDirection,
      status: nextStatus,
      piiMappingJson: nextPii,
      healthNotesJson,
      payloadDigestHex,
    });

    const usageKey =
      command.idempotencyKey?.trim() ||
      `CRM_SYNC_UPDATED:${record.id}:v${record.version}:${generateOpaqueId().slice(0, 8)}`;
    const usageMetadata = {
      dealId: record.dealId,
      dealStage: record.dealStage,
      status: record.status,
      version: record.version,
      redactedFieldsCount: redactedFields.length,
    };
    const usageEvent = await this.repo.appendUsageEvent({
      teamId: command.teamId,
      syncRecordId: record.id,
      actorId: command.actorId,
      eventType: "CRM_SYNC_UPDATED",
      units: 1,
      idempotencyKey: usageKey,
      eventHash: computeEventHashHex({
        teamId: command.teamId,
        actorId: command.actorId,
        eventType: "CRM_SYNC_UPDATED",
        idempotencyKey: usageKey,
        syncRecordId: record.id,
        units: 1,
        metadataJson: usageMetadata,
      }),
      metadataJson: usageMetadata,
    });

    const cloudEvent = buildCrmSyncCloudEvent({
      type: "com.docusend.crm.deal_sync.updated",
      teamId: command.teamId,
      subject: `deal/${record.dealId}`,
      data: {
        syncRecordId: record.id,
        dealId: record.dealId,
        dealStage: record.dealStage,
        status: record.status,
        version: record.version,
        payloadDigestHex: record.payloadDigestHex,
      },
    });

    this.recordTenantSuccess(command.teamId);
    return {
      record,
      deduplicated: false,
      redactedFields,
      degraded,
      cloudEvent,
      usageEvent,
    };
  }

  async processInboundWebhook(
    command: WebhookSyncCommand,
  ): Promise<SyncMutationResult> {
    const secret = this.assertSecretConfigured();
    this.enforceRateLimit(command.teamId);
    this.enforceCircuitBreaker(command.teamId);

    const valid = verifyWebhookSignatureHex(
      command.rawBody,
      command.signatureHeader,
      secret,
    );
    if (!valid) {
      this.recordTenantFailure(command.teamId);
      throw new CrmDealSyncError(
        401,
        "INVALID_WEBHOOK_SIGNATURE",
        "HMAC-SHA256 webhook signature verification failed.",
      );
    }

    return this.upsertDealContactSync({
      teamId: command.teamId,
      actorId: command.actorId,
      provider: command.provider,
      dealId: command.dealId,
      contactEmail: command.contactEmail,
      dealStage: command.dealStage,
      syncDirection: "INBOUND",
      piiFields: command.piiFields,
      idempotencyKey: command.idempotencyKey,
    });
  }

  async deleteDealContactSync(params: {
    teamId: string;
    actorId: string;
    id: string;
  }): Promise<{
    deleted: boolean;
    cloudEvent: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertSecretConfigured();
    this.enforceRateLimit(params.teamId);

    const deleted = await this.repo.softDeleteCascading(
      params.teamId,
      params.id,
    );
    if (!deleted) {
      throw new CrmDealSyncError(
        404,
        "SYNC_RECORD_NOT_FOUND",
        "CRM deal sync record not found or already deleted.",
      );
    }

    const cloudEvent = buildCrmSyncCloudEvent({
      type: "com.docusend.crm.deal_sync.deleted",
      teamId: params.teamId,
      subject: `sync/${params.id}`,
      data: {
        syncRecordId: params.id,
        actorId: params.actorId,
        deleted: true,
      },
    });

    return { deleted: true, cloudEvent };
  }
}

let defaultService: CrmDealSyncService | null = null;

export function getDefaultCrmDealSyncService(): CrmDealSyncService {
  if (!defaultService) {
    defaultService = new CrmDealSyncService();
  }
  return defaultService;
}
