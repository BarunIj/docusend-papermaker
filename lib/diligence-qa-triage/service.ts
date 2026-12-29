import {
  type CloudEventEnvelope,
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum } from "./crypto";
import {
  type DiligenceQaTriageRepository,
  PrismaDiligenceQaTriageRepository,
} from "./repository";
import {
  type CreateDiligenceQaTriageInput,
  DILIGENCE_QA_MEDIAN_SLA_MINS,
  DILIGENCE_QA_TRIAGE_EVENT_SOURCE,
  DILIGENCE_QA_TRIAGE_EVENT_TYPE,
  DILIGENCE_QA_TRIAGE_FEATURE_ID,
  DiligenceQaTriageError,
  type DiligenceQaTriageRecord,
  type ListDiligenceQaTriageFilter,
  type PageCoordinateCitation,
  type TriageSlaMetrics,
  type UpdateDiligenceQaTriageInput,
} from "./types";

export interface DiligenceQaTriageServiceOptions {
  repository?: DiligenceQaTriageRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export interface CreateTriageResult {
  record: DiligenceQaTriageRecord;
  deduplicated: boolean;
  sla: {
    triageLatencyMins: number;
    thresholdMins: number;
    withinSla: boolean;
  };
  event: CloudEventEnvelope;
}

export interface UpdateTriageResult {
  record: DiligenceQaTriageRecord;
  event: CloudEventEnvelope;
}

export function assertExtractiveCitations(
  citations: PageCoordinateCitation[],
): void {
  if (!Array.isArray(citations) || citations.length < 1) {
    throw new DiligenceQaTriageError(
      400,
      "CITATION_REQUIRED",
      "Strict extractive citation-only mode requires at least one page-coordinate citation.",
    );
  }
  for (const citation of citations) {
    const valid =
      typeof citation.documentId === "string" &&
      citation.documentId.trim().length > 0 &&
      Number.isInteger(citation.pageNumber) &&
      citation.pageNumber >= 1 &&
      Number.isFinite(citation.x) &&
      citation.x >= 0 &&
      Number.isFinite(citation.y) &&
      citation.y >= 0 &&
      Number.isFinite(citation.width) &&
      citation.width > 0 &&
      Number.isFinite(citation.height) &&
      citation.height > 0 &&
      typeof citation.excerpt === "string" &&
      citation.excerpt.trim().length > 0;
    if (!valid) {
      throw new DiligenceQaTriageError(
        400,
        "CITATION_REQUIRED",
        "Each citation must include valid documentId, pageNumber (>= 1), page coordinates (x, y, width, height), and excerpt.",
      );
    }
  }
}

export function computeMedianSlaMetrics(
  records: Pick<DiligenceQaTriageRecord, "triageLatencyMins">[],
): TriageSlaMetrics {
  const totalCount = records.length;
  if (totalCount === 0) {
    return {
      totalCount: 0,
      medianLatencyMins: 0,
      slaThresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
      withinSla: true,
    };
  }
  const sorted = records.map((r) => r.triageLatencyMins).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianLatencyMins =
    sorted.length % 2 === 0
      ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
      : sorted[mid];
  return {
    totalCount,
    medianLatencyMins,
    slaThresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
    withinSla: medianLatencyMins < DILIGENCE_QA_MEDIAN_SLA_MINS,
  };
}

export class DiligenceQaTriageService {
  private readonly repository: DiligenceQaTriageRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: DiligenceQaTriageServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaDiligenceQaTriageRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new DiligenceQaTriageError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Service temporarily degraded: circuit breaker is open for this team.",
      );
    }
    const rateResult = this.rateLimiter.consume(teamId, 1);
    if (!rateResult.allowed) {
      throw new DiligenceQaTriageError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded. Retry after ${rateResult.retryAfterSec}s.`,
        { retryAfterSec: rateResult.retryAfterSec },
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
      if (
        !(error instanceof DiligenceQaTriageError) ||
        error.httpStatus >= 500
      ) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  async list(
    filter: ListDiligenceQaTriageFilter,
  ): Promise<{ records: DiligenceQaTriageRecord[]; sla: TriageSlaMetrics }> {
    this.assertResilience(filter.teamId);
    const records = await this.runWithCircuitBreaker(filter.teamId, () =>
      this.repository.list(filter),
    );
    return {
      records,
      sla: computeMedianSlaMetrics(records),
    };
  }

  async create(
    actorUserId: string,
    input: CreateDiligenceQaTriageInput,
  ): Promise<CreateTriageResult> {
    this.assertResilience(input.teamId);
    assertExtractiveCitations(input.citations);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const withinSla =
          existing.triageLatencyMins < DILIGENCE_QA_MEDIAN_SLA_MINS;
        return {
          record: existing,
          deduplicated: true,
          sla: {
            triageLatencyMins: existing.triageLatencyMins,
            thresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
            withinSla,
          },
          event: createCloudEvent({
            type: DILIGENCE_QA_TRIAGE_EVENT_TYPE,
            source: DILIGENCE_QA_TRIAGE_EVENT_SOURCE,
            subject: existing.id,
            data: {
              featureId: DILIGENCE_QA_TRIAGE_FEATURE_ID,
              action: "deduplicated",
              teamId: existing.teamId,
              bidderGroupId: existing.bidderGroupId,
              status: existing.status,
              version: existing.version,
              citationCount: existing.citationsJson.length,
              auditChecksum: existing.auditChecksum,
            },
          }),
        };
      }

      const triageLatencyMins = input.triageLatencyMins ?? 18;
      const withinSla = triageLatencyMins < DILIGENCE_QA_MEDIAN_SLA_MINS;
      const effectiveStatus =
        input.status ?? (withinSla ? "ANSWERED" : "ESCALATED");

      const payloadJson: Record<string, unknown> = {
        featureId: DILIGENCE_QA_TRIAGE_FEATURE_ID,
        teamId: input.teamId,
        bidderGroupId: input.bidderGroupId,
        questionText: input.questionText,
        extractiveAnswer: input.extractiveAnswer,
        citations: input.citations,
        triageLatencyMins,
        slaThresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
        withinSla,
        status: effectiveStatus,
        version: 1,
        metadata: input.metadata ?? {},
      };

      const auditChecksum = computeAuditChecksum(
        payloadJson,
        this.signingSecret,
      );

      const record = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        bidderGroupId: input.bidderGroupId,
        questionText: input.questionText,
        extractiveAnswer: input.extractiveAnswer,
        citationsJson: input.citations,
        triageLatencyMins,
        status: effectiveStatus,
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        deduplicated: false,
        sla: {
          triageLatencyMins,
          thresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
          withinSla,
        },
        event: createCloudEvent({
          type: DILIGENCE_QA_TRIAGE_EVENT_TYPE,
          source: DILIGENCE_QA_TRIAGE_EVENT_SOURCE,
          subject: record.id,
          data: {
            featureId: DILIGENCE_QA_TRIAGE_FEATURE_ID,
            action: "created",
            teamId: record.teamId,
            bidderGroupId: record.bidderGroupId,
            status: record.status,
            version: record.version,
            citationCount: record.citationsJson.length,
            withinSla,
            auditChecksum: record.auditChecksum,
          },
        }),
      };
    });
  }

  async update(
    input: UpdateDiligenceQaTriageInput,
  ): Promise<UpdateTriageResult> {
    this.assertResilience(input.teamId);
    if (input.citations !== undefined) {
      assertExtractiveCitations(input.citations);
    }

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const current = await this.repository.findById(input.id, input.teamId);
      if (!current) {
        throw new DiligenceQaTriageError(
          404,
          "NOT_FOUND",
          "Diligence Q&A triage record not found for this team.",
        );
      }
      if (current.version !== input.expectedVersion) {
        throw new DiligenceQaTriageError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${current.version}.`,
          {
            expectedVersion: input.expectedVersion,
            currentVersion: current.version,
          },
        );
      }

      const nextVersion = current.version + 1;
      const nextStatus = input.status ?? current.status;
      const nextAnswer = input.extractiveAnswer ?? current.extractiveAnswer;
      const nextCitations = input.citations ?? current.citationsJson;
      const nextLatency = input.triageLatencyMins ?? current.triageLatencyMins;
      const withinSla = nextLatency < DILIGENCE_QA_MEDIAN_SLA_MINS;

      const payloadJson: Record<string, unknown> = {
        ...current.payloadJson,
        featureId: DILIGENCE_QA_TRIAGE_FEATURE_ID,
        teamId: current.teamId,
        bidderGroupId: current.bidderGroupId,
        questionText: current.questionText,
        extractiveAnswer: nextAnswer,
        citations: nextCitations,
        triageLatencyMins: nextLatency,
        slaThresholdMins: DILIGENCE_QA_MEDIAN_SLA_MINS,
        withinSla,
        status: nextStatus,
        version: nextVersion,
        metadata: input.metadata ?? current.payloadJson.metadata ?? {},
      };

      const auditChecksum = computeAuditChecksum(
        payloadJson,
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion(
        input.id,
        input.teamId,
        input.expectedVersion,
        {
          status: nextStatus,
          extractiveAnswer: nextAnswer,
          citationsJson: nextCitations,
          triageLatencyMins: nextLatency,
          version: nextVersion,
          auditChecksum,
          payloadJson,
        },
      );

      if (!updated) {
        throw new DiligenceQaTriageError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict updating record ${input.id}.`,
        );
      }

      return {
        record: updated,
        event: createCloudEvent({
          type: DILIGENCE_QA_TRIAGE_EVENT_TYPE,
          source: DILIGENCE_QA_TRIAGE_EVENT_SOURCE,
          subject: updated.id,
          data: {
            featureId: DILIGENCE_QA_TRIAGE_FEATURE_ID,
            action: "updated",
            teamId: updated.teamId,
            bidderGroupId: updated.bidderGroupId,
            status: updated.status,
            version: updated.version,
            citationCount: updated.citationsJson.length,
            withinSla,
            auditChecksum: updated.auditChecksum,
          },
        }),
      };
    });
  }

  async delete(
    id: string,
    teamId: string,
  ): Promise<{ deleted: true; id: string }> {
    this.assertResilience(teamId);
    return this.runWithCircuitBreaker(teamId, async () => {
      const deleted = await this.repository.delete(id, teamId);
      if (!deleted) {
        throw new DiligenceQaTriageError(
          404,
          "NOT_FOUND",
          "Diligence Q&A triage record not found for this team.",
        );
      }
      return { deleted: true, id };
    });
  }
}
