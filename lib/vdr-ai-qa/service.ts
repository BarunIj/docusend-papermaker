import { randomUUID } from "node:crypto";
import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { signVdrAiQaAuditChecksum } from "./crypto";
import type { VdrAiQaRepository } from "./repository";
import {
  VdrAiQaError,
  type VdrAiQaQueryRecord,
  type VdrDocumentChunk,
} from "./types";

export const VDR_AI_QA_EVENT_TYPE =
  "com.signet.r35.r41_r42_citation_locked_vdr_ai_q_a.v1";
const RRF_K = 60;

export interface ExecuteVdrAiQaInput {
  teamId: string;
  actorUserId: string;
  dataroomId: string;
  question: string;
  idempotencyKey?: string;
  allowedDocumentIds: string[];
  candidateChunks: VdrDocumentChunk[];
  simulateProviderFailure?: boolean;
}

export interface ExecuteVdrAiQaResult {
  record: VdrAiQaQueryRecord;
  idempotentReplay: boolean;
  cloudEvent: CloudEventEnvelope;
}

export function fuseChunksWithR22PreFilter(
  allowedDocumentIds: string[],
  candidateChunks: VdrDocumentChunk[],
): Array<VdrDocumentChunk & { rrfScore: number }> {
  const allowedSet = new Set(allowedDocumentIds);
  const authorized = candidateChunks.filter((c) =>
    allowedSet.has(c.documentId),
  );
  return authorized
    .map((chunk) => ({
      ...chunk,
      rrfScore: Number(
        (
          1 / (RRF_K + chunk.lexicalRank) +
          1 / (RRF_K + chunk.vectorRank)
        ).toFixed(6),
      ),
    }))
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
      const docCmp = a.documentId.localeCompare(b.documentId);
      if (docCmp !== 0) return docCmp;
      return a.pageNumber - b.pageNumber;
    });
}

export class VdrAiQaService {
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();

  constructor(
    private readonly repository: VdrAiQaRepository,
    options?: {
      circuitBreaker?: TenantSlidingWindowCircuitBreaker;
      rateLimiter?: TenantTokenBucketRateLimiter;
    },
  ) {
    this.circuitBreaker =
      options?.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options?.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
  }

  setTenantDegraded(teamId: string, degraded: boolean): void {
    if (degraded) {
      this.degradedTenants.add(teamId);
    } else {
      this.degradedTenants.delete(teamId);
    }
  }

  async executeQuery(
    input: ExecuteVdrAiQaInput,
  ): Promise<ExecuteVdrAiQaResult> {
    const rate = this.rateLimiter.consume(input.teamId);
    if (!rate.allowed) {
      throw new VdrAiQaError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Tenant rate limit exceeded for VDR AI Q&A.",
        { teamId: input.teamId },
        rate.retryAfterSec,
      );
    }

    const idempotencyKey = input.idempotencyKey ?? `qa_${randomUUID()}`;
    const existing = await this.repository.findByIdempotencyKey(
      input.teamId,
      idempotencyKey,
    );
    if (existing) {
      return {
        record: existing,
        idempotentReplay: true,
        cloudEvent: createCloudEvent({
          type: VDR_AI_QA_EVENT_TYPE,
          source: `/teams/${input.teamId}/vdr-ai-qa`,
          subject: existing.id,
          data: {
            queryId: existing.id,
            teamId: existing.teamId,
            status: existing.status,
            citationCount: existing.citationCount,
            idempotentReplay: true,
          },
        }),
      };
    }

    const ranked = fuseChunksWithR22PreFilter(
      input.allowedDocumentIds,
      input.candidateChunks,
    );
    if (ranked.length === 0) {
      throw new VdrAiQaError(
        403,
        "CITATIONS_UNGROUNDED_OR_DENIED",
        "No authorized citations matched R22 pre-filter; ungrounded answer blocked.",
      );
    }

    let degradedMode = this.degradedTenants.has(input.teamId);
    if (this.circuitBreaker.isOpen(input.teamId)) {
      degradedMode = true;
    } else if (input.simulateProviderFailure) {
      const opened = this.circuitBreaker.recordFailure(input.teamId);
      if (opened) {
        this.degradedTenants.add(input.teamId);
      }
      degradedMode = true;
    } else {
      this.circuitBreaker.recordSuccess(input.teamId);
    }

    const topCitations = ranked.slice(0, 5);
    const citationLines = topCitations.map(
      (c, idx) =>
        `[${idx + 1}] (${c.documentId}#p${c.pageNumber}): ${c.snippet}`,
    );
    const answerText = degradedMode
      ? `Offline extractive citations for "${input.question}": ${citationLines.join(" ")}`
      : `Grounded answer for "${input.question}": ${citationLines.join(" ")}`;
    const status = degradedMode ? "DEGRADED_COMPLETED" : "COMPLETED";

    const payloadJson: Record<string, unknown> = {
      dataroomId: input.dataroomId,
      question: input.question,
      status,
      degradedMode,
      citationIds: topCitations.map((c) => `${c.documentId}#p${c.pageNumber}`),
    };
    const auditChecksum = signVdrAiQaAuditChecksum({
      teamId: input.teamId,
      idempotencyKey,
      status,
      answerText,
      citationCount: topCitations.length,
    });

    const record = await this.repository.createWithCitations({
      teamId: input.teamId,
      dataroomId: input.dataroomId,
      idempotencyKey,
      question: input.question,
      answerText,
      citationCount: topCitations.length,
      degradedMode,
      status,
      auditChecksum,
      payloadJson,
      createdByUserId: input.actorUserId,
      citations: topCitations.map((c) => ({
        documentId: c.documentId,
        pageNumber: c.pageNumber,
        snippet: c.snippet,
        rrfScore: c.rrfScore,
      })),
    });

    return {
      record,
      idempotentReplay: false,
      cloudEvent: createCloudEvent({
        type: VDR_AI_QA_EVENT_TYPE,
        source: `/teams/${input.teamId}/vdr-ai-qa`,
        subject: record.id,
        data: {
          queryId: record.id,
          teamId: record.teamId,
          status: record.status,
          citationCount: record.citationCount,
          degradedMode: record.degradedMode,
        },
      }),
    };
  }

  async listQueries(params: {
    teamId: string;
    dataroomId?: string;
    limit: number;
  }): Promise<VdrAiQaQueryRecord[]> {
    return this.repository.list(params);
  }

  async updateQuery(params: {
    teamId: string;
    id: string;
    expectedVersion: number;
    status: string;
    reviewerNote?: string;
  }): Promise<{ record: VdrAiQaQueryRecord; cloudEvent: CloudEventEnvelope }> {
    const existing = await this.repository.findById(params.teamId, params.id);
    if (!existing) {
      throw new VdrAiQaError(404, "NOT_FOUND", "VDR AI Q&A query not found.");
    }
    const payloadJson: Record<string, unknown> = {
      ...(existing.payloadJson ?? {}),
      status: params.status,
      ...(params.reviewerNote ? { reviewerNote: params.reviewerNote } : {}),
    };
    const auditChecksum = signVdrAiQaAuditChecksum({
      teamId: params.teamId,
      id: params.id,
      version: params.expectedVersion + 1,
      status: params.status,
    });
    const updated = await this.repository.updateOptimistic({
      teamId: params.teamId,
      id: params.id,
      expectedVersion: params.expectedVersion,
      status: params.status,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new VdrAiQaError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Version conflict updating VDR AI Q&A query.",
      );
    }
    return {
      record: updated,
      cloudEvent: createCloudEvent({
        type: VDR_AI_QA_EVENT_TYPE,
        source: `/teams/${params.teamId}/vdr-ai-qa`,
        subject: updated.id,
        data: {
          queryId: updated.id,
          teamId: updated.teamId,
          status: updated.status,
          version: updated.version,
        },
      }),
    };
  }

  async deleteQuery(teamId: string, id: string): Promise<void> {
    const deleted = await this.repository.deleteCascade(teamId, id);
    if (!deleted) {
      throw new VdrAiQaError(404, "NOT_FOUND", "VDR AI Q&A query not found.");
    }
  }
}
