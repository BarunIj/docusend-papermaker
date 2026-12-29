import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";

import { computeVdrSearchAuditChecksum } from "./crypto";
import type { VdrSemanticSearchRepository } from "./repository";
import {
  VDR_SEMANTIC_SEARCH_EVENT_SOURCE,
  VDR_SEMANTIC_SEARCH_EVENT_TYPE,
  VDR_SEMANTIC_SEARCH_FEATURE_ID,
  VDR_SEMANTIC_SEARCH_SLA_P95_MS,
  VdrSemanticSearchError,
  type CreateVdrSemanticSearchInput,
  type DeleteVdrSemanticSearchInput,
  type ListVdrSemanticSearchInput,
  type MatchedBbox,
  type UpdateVdrSemanticSearchStatusInput,
  type VdrSearchStatus,
  type VdrSemanticSearchRecord,
} from "./types";

export interface VdrSemanticSearchServiceOptions {
  repository: VdrSemanticSearchRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  nowMs?: () => number;
}

export interface VdrSemanticSearchMutationResult {
  record: VdrSemanticSearchRecord;
  event: CloudEventEnvelope<Record<string, unknown>> | null;
  deduplicated: boolean;
  slaCompliant: boolean;
  degraded: boolean;
  pdfJsDeepLink: string;
}

export function buildPdfJsDeepLink(bbox: MatchedBbox): string {
  if (!bbox.documentId.trim() || !bbox.folderId.trim()) {
    throw new VdrSemanticSearchError(
      400,
      "INVALID_BBOX_REFERENCE",
      "matchedBbox.documentId and matchedBbox.folderId are required.",
    );
  }
  if (!Number.isInteger(bbox.page) || bbox.page < 1) {
    throw new VdrSemanticSearchError(
      400,
      "INVALID_BBOX_PAGE",
      "matchedBbox.page must be a positive integer.",
    );
  }
  if (
    !Number.isFinite(bbox.x0) ||
    !Number.isFinite(bbox.y0) ||
    !Number.isFinite(bbox.x1) ||
    !Number.isFinite(bbox.y1) ||
    bbox.x0 < 0 ||
    bbox.y0 < 0 ||
    bbox.x1 <= bbox.x0 ||
    bbox.y1 <= bbox.y0
  ) {
    throw new VdrSemanticSearchError(
      400,
      "INVALID_BBOX_COORDINATES",
      "matchedBbox coordinates must satisfy 0 <= x0 < x1 and 0 <= y0 < y1.",
    );
  }
  return `/viewer/${encodeURIComponent(bbox.documentId)}#page=${bbox.page}&bbox=${bbox.x0},${bbox.y0},${bbox.x1},${bbox.y1}`;
}

export function validateFolderAcl(
  bbox: MatchedBbox,
  allowedFolderIds?: string[],
): void {
  if (!allowedFolderIds) {
    return;
  }
  const normalizedAllowed = new Set(allowedFolderIds.map((f) => f.trim()));
  if (!normalizedAllowed.has(bbox.folderId.trim())) {
    throw new VdrSemanticSearchError(
      403,
      "FOLDER_ACL_DENIED",
      `Access denied: folder "${bbox.folderId}" is outside the caller's permitted folder ACL scope.`,
    );
  }
}

export function evaluateSearchSla(latencyMs: number): {
  slaCompliant: boolean;
  degraded: boolean;
  thresholdMs: number;
} {
  const slaCompliant = latencyMs < VDR_SEMANTIC_SEARCH_SLA_P95_MS;
  return {
    slaCompliant,
    degraded: !slaCompliant,
    thresholdMs: VDR_SEMANTIC_SEARCH_SLA_P95_MS,
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { code?: unknown }).code === "P2002";
}

export class VdrSemanticSearchService {
  private readonly repository: VdrSemanticSearchRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly nowMs: () => number;

  constructor(options: VdrSemanticSearchServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  private enforceGuards(teamId: string): void {
    const now = this.nowMs();
    if (this.circuitBreaker.isOpen(teamId, now)) {
      throw new VdrSemanticSearchError(
        503,
        "CIRCUIT_OPEN",
        "VDR semantic search circuit breaker is open for this team. Please retry shortly.",
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1, now);
    if (!rate.allowed) {
      throw new VdrSemanticSearchError(
        429,
        "RATE_LIMITED",
        "Rate limit exceeded for VDR semantic search.",
        rate.retryAfterSec,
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
    } catch (err) {
      if (err instanceof VdrSemanticSearchError) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.nowMs());
      throw err;
    }
  }

  async getById(teamId: string, id: string): Promise<VdrSemanticSearchRecord> {
    this.enforceGuards(teamId);
    const record = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!record || record.teamId !== teamId) {
      throw new VdrSemanticSearchError(
        404,
        "INDEX_NOT_FOUND",
        `Semantic VDR search index "${id}" was not found for this team.`,
      );
    }
    return record;
  }

  async list(
    input: ListVdrSemanticSearchInput,
  ): Promise<VdrSemanticSearchRecord[]> {
    this.enforceGuards(input.teamId);
    return this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.listByTeam({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        status: input.status,
        limit: input.limit ?? 50,
      }),
    );
  }

  async createIndex(
    input: CreateVdrSemanticSearchInput,
  ): Promise<VdrSemanticSearchMutationResult> {
    this.enforceGuards(input.teamId);
    validateFolderAcl(input.matchedBbox, input.allowedFolderIds);
    const pdfJsDeepLink = buildPdfJsDeepLink(input.matchedBbox);
    const enrichedBbox: MatchedBbox = {
      ...input.matchedBbox,
      pdfJsDeepLink,
    };

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );
    if (existing) {
      const existingSla = evaluateSearchSla(existing.searchLatencyMs);
      return {
        record: existing,
        event: null,
        deduplicated: true,
        slaCompliant: existingSla.slaCompliant,
        degraded: existingSla.degraded || existing.status === "DEGRADED",
        pdfJsDeepLink:
          existing.matchedBboxJson.pdfJsDeepLink ??
          buildPdfJsDeepLink(existing.matchedBboxJson),
      };
    }

    const searchLatencyMs = input.searchLatencyMs ?? 110;
    const sla = evaluateSearchSla(searchLatencyMs);
    const effectiveStatus: VdrSearchStatus = sla.degraded
      ? "DEGRADED"
      : (input.status ?? "INDEXED");
    const version = 1;

    const auditChecksum = computeVdrSearchAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        dataroomId: input.dataroomId,
        queryText: input.queryText,
        matchedBbox: enrichedBbox,
        searchLatencyMs,
        status: effectiveStatus,
        version,
        createdByUserId: input.createdByUserId,
      },
      this.signingSecret,
    );

    const payloadJson: Record<string, unknown> = {
      ...(input.payloadJson ?? {}),
      featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
      pdfJsDeepLink,
      slaThresholdMs: sla.thresholdMs,
      slaCompliant: sla.slaCompliant,
      folderAclChecked: input.allowedFolderIds !== undefined,
    };

    let record: VdrSemanticSearchRecord;
    try {
      record = await this.runWithCircuitBreaker(input.teamId, () =>
        this.repository.create({
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          dataroomId: input.dataroomId,
          queryText: input.queryText,
          matchedBboxJson: enrichedBbox,
          searchLatencyMs,
          status: effectiveStatus,
          version,
          auditChecksum,
          payloadJson,
          createdByUserId: input.createdByUserId,
        }),
      );
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const raced = await this.repository.findByIdempotencyKey(
          input.teamId,
          input.idempotencyKey,
        );
        if (raced) {
          const racedSla = evaluateSearchSla(raced.searchLatencyMs);
          return {
            record: raced,
            event: null,
            deduplicated: true,
            slaCompliant: racedSla.slaCompliant,
            degraded: racedSla.degraded || raced.status === "DEGRADED",
            pdfJsDeepLink:
              raced.matchedBboxJson.pdfJsDeepLink ??
              buildPdfJsDeepLink(raced.matchedBboxJson),
          };
        }
      }
      throw err;
    }

    const event = createCloudEvent({
      type: VDR_SEMANTIC_SEARCH_EVENT_TYPE,
      source: VDR_SEMANTIC_SEARCH_EVENT_SOURCE,
      subject: `${record.teamId}/datarooms/${record.dataroomId}/indexes/${record.id}`,
      data: {
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        action: "created",
        id: record.id,
        teamId: record.teamId,
        dataroomId: record.dataroomId,
        status: record.status,
        version: record.version,
        searchLatencyMs: record.searchLatencyMs,
        slaCompliant: sla.slaCompliant,
        pdfJsDeepLink,
        auditChecksum: record.auditChecksum,
      },
    });

    return {
      record,
      event,
      deduplicated: false,
      slaCompliant: sla.slaCompliant,
      degraded: sla.degraded || record.status === "DEGRADED",
      pdfJsDeepLink,
    };
  }

  async updateStatus(
    input: UpdateVdrSemanticSearchStatusInput,
  ): Promise<VdrSemanticSearchMutationResult> {
    this.enforceGuards(input.teamId);

    const current = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!current || current.teamId !== input.teamId) {
      throw new VdrSemanticSearchError(
        404,
        "INDEX_NOT_FOUND",
        `Semantic VDR search index "${input.id}" was not found for this team.`,
      );
    }

    if (current.version !== input.expectedVersion) {
      throw new VdrSemanticSearchError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict for index "${input.id}": expected ${input.expectedVersion}, current is ${current.version}.`,
      );
    }

    const bboxToUse = input.matchedBbox ?? current.matchedBboxJson;
    if (input.matchedBbox || input.allowedFolderIds) {
      validateFolderAcl(bboxToUse, input.allowedFolderIds);
    }
    const pdfJsDeepLink = buildPdfJsDeepLink(bboxToUse);
    const enrichedBbox: MatchedBbox = {
      ...bboxToUse,
      pdfJsDeepLink,
    };

    const searchLatencyMs = input.searchLatencyMs ?? current.searchLatencyMs;
    const sla = evaluateSearchSla(searchLatencyMs);
    const effectiveStatus: VdrSearchStatus = sla.degraded
      ? "DEGRADED"
      : input.status;
    const nextVersion = current.version + 1;

    const auditChecksum = computeVdrSearchAuditChecksum(
      {
        teamId: current.teamId,
        idempotencyKey: current.idempotencyKey,
        dataroomId: current.dataroomId,
        queryText: current.queryText,
        matchedBbox: enrichedBbox,
        searchLatencyMs,
        status: effectiveStatus,
        version: nextVersion,
        createdByUserId: current.createdByUserId,
      },
      this.signingSecret,
    );

    const payloadJson: Record<string, unknown> = {
      ...current.payloadJson,
      ...(input.payloadJson ?? {}),
      featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
      pdfJsDeepLink,
      slaThresholdMs: sla.thresholdMs,
      slaCompliant: sla.slaCompliant,
    };

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithOptimisticLock({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: effectiveStatus,
        searchLatencyMs,
        matchedBboxJson: enrichedBbox,
        auditChecksum,
        payloadJson,
      }),
    );

    if (!updated) {
      throw new VdrSemanticSearchError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict while updating index "${input.id}" (expected version ${input.expectedVersion}).`,
      );
    }

    const event = createCloudEvent({
      type: VDR_SEMANTIC_SEARCH_EVENT_TYPE,
      source: VDR_SEMANTIC_SEARCH_EVENT_SOURCE,
      subject: `${updated.teamId}/datarooms/${updated.dataroomId}/indexes/${updated.id}`,
      data: {
        featureId: VDR_SEMANTIC_SEARCH_FEATURE_ID,
        action: "status_updated",
        id: updated.id,
        teamId: updated.teamId,
        dataroomId: updated.dataroomId,
        previousStatus: current.status,
        status: updated.status,
        version: updated.version,
        searchLatencyMs: updated.searchLatencyMs,
        slaCompliant: sla.slaCompliant,
        pdfJsDeepLink,
        auditChecksum: updated.auditChecksum,
      },
    });

    return {
      record: updated,
      event,
      deduplicated: false,
      slaCompliant: sla.slaCompliant,
      degraded: sla.degraded || updated.status === "DEGRADED",
      pdfJsDeepLink,
    };
  }

  async deleteIndex(
    input: DeleteVdrSemanticSearchInput,
  ): Promise<{ deleted: true; id: string; teamId: string }> {
    this.enforceGuards(input.teamId);
    const deleted = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.delete(input.teamId, input.id),
    );
    if (!deleted) {
      throw new VdrSemanticSearchError(
        404,
        "INDEX_NOT_FOUND",
        `Semantic VDR search index "${input.id}" was not found for this team.`,
      );
    }
    return { deleted: true, id: input.id, teamId: input.teamId };
  }
}
