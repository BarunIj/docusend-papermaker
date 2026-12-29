import { createHash } from "node:crypto";
import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import { computeCheckpointAuditChecksum } from "./crypto";
import {
  type HybridSearchRepository,
  PrismaHybridSearchRepository,
} from "./repository";
import type { CreateCheckpointInput, UpdateCheckpointInput } from "./schema";
import {
  type CheckpointDeleteResult,
  type CheckpointMutationResult,
  type HybridSearchCloudEvent,
  HybridSearchError,
  type HybridSearchEventAction,
  type HybridSearchEventData,
  type HybridSearchHit,
  type HybridSearchQueryResult,
  type IndexedSearchDocument,
  type SearchCheckpointPayload,
  type SearchSyncCheckpointRecord,
} from "./types";

export const HYBRID_SEARCH_CLOUDEVENT_TYPE =
  "com.signet.r35.r24_hybrid_lexical_vector_search_adapter.v1";
export const HYBRID_SEARCH_CLOUDEVENT_SOURCE =
  "/api/v2/docusend_papermaker/r24-hybrid-lexical-vector-search-adapter";

/**
 * Symmetric int8 scalar quantization for ANN vector search.
 */
export function quantizeVectorInt8(vector: number[]): number[] {
  if (vector.length === 0) return [];
  let maxAbs = 0;
  for (const val of vector) {
    const abs = Math.abs(val);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs === 0) {
    return vector.map(() => 0);
  }
  return vector.map((val) =>
    Math.max(-127, Math.min(127, Math.round((val / maxAbs) * 127))),
  );
}

/**
 * Cosine similarity computed over int8-quantized vectors.
 */
export function quantizedCosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Number((dot / denom).toFixed(6));
}

export function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((token) => token.length > 0);
}

/**
 * Deterministic fallback query embedding when callers provide only a lexical query.
 */
export function deriveQueryEmbedding(query: string, dims: number): number[] {
  const vec = new Array<number>(dims).fill(0);
  const tokens = tokenizeText(query);
  for (const token of tokens) {
    const digest = createHash("sha256").update(token, "utf8").digest();
    const hash = digest.readUInt32BE(0);
    const idx = hash % dims;
    const sign = (digest[4] & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  return quantizeVectorInt8(vec);
}

/**
 * Compares monotonic cursor tokens. Supports numeric tokens (e.g. "10" > "2")
 * and prefixed monotonic tokens (e.g. "cursor-0010" > "cursor-0002"), falling
 * back to lexicographic ordering.
 * Returns < 0 if next < prev (regression), 0 if equal, > 0 if next > prev.
 */
export function compareMonotonicCursor(prev: string, next: string): number {
  if (prev === next) return 0;
  const numPattern = /^(.*?)(\d+)$/;
  const prevMatch = numPattern.exec(prev);
  const nextMatch = numPattern.exec(next);
  if (prevMatch && nextMatch && prevMatch[1] === nextMatch[1]) {
    const prevNum = BigInt(prevMatch[2]);
    const nextNum = BigInt(nextMatch[2]);
    if (nextNum < prevNum) return -1;
    if (nextNum > prevNum) return 1;
    return 0;
  }
  return next.localeCompare(prev);
}

/**
 * R22 ACL Pre-Filter: strictly removes unauthorized documents BEFORE
 * lexical BM25 and quantized ANN vector scoring.
 */
export function applyR22AclPreFilter(
  documents: IndexedSearchDocument[],
  actor: AuthenticatedTeamContext,
  checkpointTeamId: string,
): { authorized: IndexedSearchDocument[]; filteredOutCount: number } {
  const authorized: IndexedSearchDocument[] = [];
  let filteredOutCount = 0;

  for (const doc of documents) {
    const docTeamId = doc.aclTeamId ?? checkpointTeamId;
    if (docTeamId !== actor.teamId) {
      filteredOutCount += 1;
      continue;
    }
    const roleAllowed = doc.aclRoles.includes(actor.role);
    const userAllowed =
      Array.isArray(doc.aclUserIds) && doc.aclUserIds.includes(actor.userId);
    if (roleAllowed || userAllowed) {
      authorized.push(doc);
    } else {
      filteredOutCount += 1;
    }
  }

  return { authorized, filteredOutCount };
}

/**
 * Okapi BM25 lexical scoring across pre-filtered documents.
 */
export function computeBm25Scores(
  documents: IndexedSearchDocument[],
  query: string,
  k1 = 1.5,
  b = 0.75,
): Map<string, number> {
  const scores = new Map<string, number>();
  const queryTerms = Array.from(new Set(tokenizeText(query)));
  const n = documents.length;
  if (n === 0 || queryTerms.length === 0) {
    for (const doc of documents) {
      scores.set(doc.docId, 0);
    }
    return scores;
  }

  const docTermFreqs = new Map<string, Map<string, number>>();
  const docLengths = new Map<string, number>();
  const docFreq = new Map<string, number>();
  let totalLength = 0;

  for (const doc of documents) {
    const tokens = tokenizeText(`${doc.title} ${doc.content}`);
    docLengths.set(doc.docId, tokens.length);
    totalLength += tokens.length;
    const tf = new Map<string, number>();
    for (const token of tokens) {
      tf.set(token, (tf.get(token) ?? 0) + 1);
    }
    docTermFreqs.set(doc.docId, tf);
    for (const term of queryTerms) {
      if ((tf.get(term) ?? 0) > 0) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }
  }

  const avgDocLength = totalLength / n || 1;

  for (const doc of documents) {
    const tfMap = docTermFreqs.get(doc.docId)!;
    const dl = docLengths.get(doc.docId) ?? 0;
    let score = 0;
    for (const term of queryTerms) {
      const freq = tfMap.get(term) ?? 0;
      if (freq === 0) continue;
      const df = docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const numerator = freq * (k1 + 1);
      const denominator = freq + k1 * (1 - b + b * (dl / avgDocLength));
      score += idf * (numerator / denominator);
    }
    scores.set(doc.docId, Number(score.toFixed(6)));
  }

  return scores;
}

/**
 * Reciprocal Rank Fusion (RRF) combining BM25 lexical ranks and quantized ANN vector ranks.
 */
export function rankHybridDocumentsRrf(params: {
  documents: IndexedSearchDocument[];
  query: string;
  queryEmbedding?: number[];
  rrfK?: number;
  bm25K1?: number;
  bm25B?: number;
  lexicalWeight?: number;
  vectorWeight?: number;
  topK?: number;
}): HybridSearchHit[] {
  const {
    documents,
    query,
    queryEmbedding,
    rrfK = 60,
    bm25K1 = 1.5,
    bm25B = 0.75,
    lexicalWeight = 0.5,
    vectorWeight = 0.5,
    topK = 10,
  } = params;

  if (documents.length === 0) return [];

  const bm25Scores = computeBm25Scores(documents, query, bm25K1, bm25B);

  const dims =
    queryEmbedding?.length ??
    documents[0].quantizedEmbedding?.length ??
    documents[0].embedding.length;
  const quantizedQuery = queryEmbedding
    ? quantizeVectorInt8(queryEmbedding)
    : deriveQueryEmbedding(query, dims);

  const vectorScores = new Map<string, number>();
  for (const doc of documents) {
    const docQuantized =
      doc.quantizedEmbedding && doc.quantizedEmbedding.length > 0
        ? doc.quantizedEmbedding
        : quantizeVectorInt8(doc.embedding);
    vectorScores.set(
      doc.docId,
      quantizedCosineSimilarity(quantizedQuery, docQuantized),
    );
  }

  // Rank lexical (only positive BM25 scores get a lexical rank)
  const lexicalSorted = documents
    .map((doc) => ({ docId: doc.docId, score: bm25Scores.get(doc.docId) ?? 0 }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId));

  const lexicalRanks = new Map<string, number>();
  lexicalSorted.forEach((item, idx) => {
    lexicalRanks.set(item.docId, idx + 1);
  });

  // Rank vector ANN (all positive/non-negative or ranked by cosine similarity)
  const vectorSorted = documents
    .map((doc) => ({
      docId: doc.docId,
      score: vectorScores.get(doc.docId) ?? 0,
    }))
    .sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId));

  const vectorRanks = new Map<string, number>();
  vectorSorted.forEach((item, idx) => {
    vectorRanks.set(item.docId, idx + 1);
  });

  const hits: HybridSearchHit[] = documents.map((doc) => {
    const lexicalScore = bm25Scores.get(doc.docId) ?? 0;
    const lexicalRank = lexicalRanks.get(doc.docId) ?? null;
    const vectorScore = vectorScores.get(doc.docId) ?? 0;
    const vectorRank = vectorRanks.get(doc.docId) ?? null;

    const lexComponent =
      lexicalRank !== null ? lexicalWeight / (rrfK + lexicalRank) : 0;
    const vecComponent =
      vectorRank !== null ? vectorWeight / (rrfK + vectorRank) : 0;
    const rrfScore = Number((lexComponent + vecComponent).toFixed(8));

    const snippet =
      doc.content.length > 180
        ? `${doc.content.slice(0, 177).trim()}...`
        : doc.content;

    return {
      docId: doc.docId,
      title: doc.title,
      snippet,
      lexicalScore,
      lexicalRank,
      vectorScore,
      vectorRank,
      rrfScore,
      aclVerified: true,
      metadata: doc.metadata,
    };
  });

  hits.sort(
    (a, b) =>
      b.rrfScore - a.rrfScore ||
      b.lexicalScore - a.lexicalScore ||
      b.vectorScore - a.vectorScore ||
      a.docId.localeCompare(b.docId),
  );

  return hits.slice(0, topK);
}

export interface HybridSearchServiceOptions {
  repository?: HybridSearchRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
}

export class HybridSearchService {
  public readonly repository: HybridSearchRepository;
  public readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  public readonly rateLimiter: TenantTokenBucketRateLimiter;

  constructor(options: HybridSearchServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaHybridSearchRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
  }

  private enforceTenantGuards(teamId: string): void {
    const rateResult = this.rateLimiter.consume(teamId, 1);
    if (!rateResult.allowed) {
      throw new HybridSearchError(
        429,
        "RATE_LIMITED",
        `Tenant rate limit exceeded for team "${teamId}". Retry after ${rateResult.retryAfterSec}s.`,
        {
          retryAfterSec: rateResult.retryAfterSec,
          remaining: rateResult.remaining,
        },
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new HybridSearchError(
        503,
        "CIRCUIT_OPEN",
        `Hybrid search adapter circuit breaker is open for team "${teamId}".`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof HybridSearchError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId);
      if (this.circuitBreaker.isOpen(teamId)) {
        throw new HybridSearchError(
          503,
          "CIRCUIT_OPEN",
          `Hybrid search adapter tripped circuit breaker for team "${teamId}".`,
        );
      }
      throw error;
    }
  }

  private buildCloudEvent(
    action: HybridSearchEventAction,
    data: Omit<HybridSearchEventData, "action">,
  ): HybridSearchCloudEvent {
    const subject = data.checkpointId
      ? `team/${data.teamId}/index/${data.indexName}/checkpoint/${data.checkpointId}`
      : `team/${data.teamId}/index/${data.indexName}`;

    return createCloudEvent<HybridSearchEventData>({
      type: HYBRID_SEARCH_CLOUDEVENT_TYPE,
      source: HYBRID_SEARCH_CLOUDEVENT_SOURCE,
      subject,
      data: {
        action,
        ...data,
      },
    });
  }

  private prepareDocuments(
    documents: IndexedSearchDocument[],
    teamId: string,
  ): IndexedSearchDocument[] {
    return documents.map((doc) => ({
      ...doc,
      aclTeamId: doc.aclTeamId ?? teamId,
      quantizedEmbedding: quantizeVectorInt8(doc.embedding),
    }));
  }

  async listCheckpoints(
    actor: AuthenticatedTeamContext,
    indexName?: string,
  ): Promise<SearchSyncCheckpointRecord[]> {
    this.enforceTenantGuards(actor.teamId);
    return this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.listByTeam(actor.teamId, indexName),
    );
  }

  async getCheckpoint(
    actor: AuthenticatedTeamContext,
    id: string,
  ): Promise<SearchSyncCheckpointRecord> {
    this.enforceTenantGuards(actor.teamId);
    const record = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findById(actor.teamId, id),
    );
    if (!record) {
      throw new HybridSearchError(
        404,
        "CHECKPOINT_NOT_FOUND",
        `Search sync checkpoint "${id}" was not found for team "${actor.teamId}".`,
      );
    }
    return record;
  }

  async executeHybridSearch(
    actor: AuthenticatedTeamContext,
    params: {
      indexName?: string;
      checkpointId?: string;
      query: string;
      queryEmbedding?: number[];
      topK?: number;
    },
  ): Promise<HybridSearchQueryResult> {
    this.enforceTenantGuards(actor.teamId);

    const checkpoint = await this.runWithCircuitBreaker(
      actor.teamId,
      async () => {
        if (params.checkpointId) {
          return this.repository.findById(actor.teamId, params.checkpointId);
        }
        const list = await this.repository.listByTeam(
          actor.teamId,
          params.indexName,
        );
        return list[0] ?? null;
      },
    );

    if (params.checkpointId && !checkpoint) {
      throw new HybridSearchError(
        404,
        "CHECKPOINT_NOT_FOUND",
        `Search sync checkpoint "${params.checkpointId}" was not found.`,
      );
    }

    const indexName =
      checkpoint?.indexName ?? params.indexName ?? "default-index";
    const payload = checkpoint?.payloadJson;
    const rawDocs = payload?.documents ?? [];

    const { authorized, filteredOutCount } = applyR22AclPreFilter(
      rawDocs,
      actor,
      checkpoint?.teamId ?? actor.teamId,
    );

    const hits = rankHybridDocumentsRrf({
      documents: authorized,
      query: params.query,
      queryEmbedding: params.queryEmbedding,
      rrfK: payload?.rrfK ?? 60,
      bm25K1: payload?.bm25K1 ?? 1.5,
      bm25B: payload?.bm25B ?? 0.75,
      lexicalWeight: payload?.lexicalWeight ?? 0.5,
      vectorWeight: payload?.vectorWeight ?? 0.5,
      topK: params.topK ?? 10,
    });

    const event = this.buildCloudEvent("search.executed", {
      teamId: actor.teamId,
      indexName,
      checkpointId: checkpoint?.id,
      cursorToken: checkpoint?.cursorToken,
      indexedDocCount: checkpoint?.indexedDocCount ?? 0,
      version: checkpoint?.version,
      actorUserId: actor.userId,
      resultCount: hits.length,
      aclFilteredCount: filteredOutCount,
    });

    return {
      indexName,
      query: params.query,
      totalCandidates: rawDocs.length,
      aclFilteredCount: filteredOutCount,
      hits,
      checkpointId: checkpoint?.id ?? null,
      cursorToken: checkpoint?.cursorToken ?? null,
      event,
    };
  }

  async createCheckpoint(
    actor: AuthenticatedTeamContext,
    input: CreateCheckpointInput,
  ): Promise<CheckpointMutationResult> {
    this.enforceTenantGuards(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findByIdempotencyKey(actor.teamId, input.idempotencyKey),
    );

    if (existing) {
      if (
        existing.indexName !== input.indexName ||
        existing.cursorToken !== input.cursorToken
      ) {
        throw new HybridSearchError(
          409,
          "IDEMPOTENCY_CONFLICT",
          `Idempotency key "${input.idempotencyKey}" is already bound to a different checkpoint payload.`,
          {
            existingCheckpointId: existing.id,
            existingIndexName: existing.indexName,
            existingCursorToken: existing.cursorToken,
          },
        );
      }

      const replayEvent = this.buildCloudEvent("checkpoint.created", {
        teamId: existing.teamId,
        indexName: existing.indexName,
        checkpointId: existing.id,
        cursorToken: existing.cursorToken,
        indexedDocCount: existing.indexedDocCount,
        version: existing.version,
        actorUserId: actor.userId,
        auditChecksum: existing.auditChecksum,
        idempotencyReplay: true,
      });

      return {
        checkpoint: existing,
        idempotencyReplay: true,
        event: replayEvent,
      };
    }

    // Enforce monotonic cursor against latest checkpoint for the same indexName
    const existingForIndex = await this.runWithCircuitBreaker(
      actor.teamId,
      () => this.repository.listByTeam(actor.teamId, input.indexName),
    );
    if (existingForIndex.length > 0) {
      const latest = existingForIndex[0];
      if (compareMonotonicCursor(latest.cursorToken, input.cursorToken) < 0) {
        throw new HybridSearchError(
          409,
          "MONOTONIC_CURSOR_REGRESSION",
          `Cursor token "${input.cursorToken}" regresses behind latest checkpoint cursor "${latest.cursorToken}" for index "${input.indexName}".`,
          {
            latestCursorToken: latest.cursorToken,
            attemptedCursorToken: input.cursorToken,
          },
        );
      }
    }

    const preparedDocs = this.prepareDocuments(input.documents, actor.teamId);
    const payloadJson: SearchCheckpointPayload = {
      documents: preparedDocs,
      rrfK: input.rrfK,
      bm25K1: input.bm25K1,
      bm25B: input.bm25B,
      quantizationBits: 8,
      lexicalWeight: input.lexicalWeight,
      vectorWeight: input.vectorWeight,
    };

    const indexedDocCount = preparedDocs.length;
    const version = 1;
    const auditChecksum = computeCheckpointAuditChecksum({
      teamId: actor.teamId,
      idempotencyKey: input.idempotencyKey,
      indexName: input.indexName,
      cursorToken: input.cursorToken,
      indexedDocCount,
      status: input.status,
      version,
      payloadJson,
    });

    const created = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.create({
        teamId: actor.teamId,
        idempotencyKey: input.idempotencyKey,
        indexName: input.indexName,
        cursorToken: input.cursorToken,
        indexedDocCount,
        status: input.status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actor.userId,
      }),
    );

    const event = this.buildCloudEvent("checkpoint.created", {
      teamId: created.teamId,
      indexName: created.indexName,
      checkpointId: created.id,
      cursorToken: created.cursorToken,
      indexedDocCount: created.indexedDocCount,
      version: created.version,
      actorUserId: actor.userId,
      auditChecksum: created.auditChecksum,
      idempotencyReplay: false,
    });

    return {
      checkpoint: created,
      idempotencyReplay: false,
      event,
    };
  }

  async updateCheckpoint(
    actor: AuthenticatedTeamContext,
    input: UpdateCheckpointInput,
  ): Promise<CheckpointMutationResult> {
    this.enforceTenantGuards(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findById(actor.teamId, input.id),
    );
    if (!existing) {
      throw new HybridSearchError(
        404,
        "CHECKPOINT_NOT_FOUND",
        `Search sync checkpoint "${input.id}" was not found for team "${actor.teamId}".`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new HybridSearchError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          currentVersion: existing.version,
        },
      );
    }

    const nextCursorToken = input.cursorToken ?? existing.cursorToken;
    if (
      input.cursorToken !== undefined &&
      compareMonotonicCursor(existing.cursorToken, input.cursorToken) < 0
    ) {
      throw new HybridSearchError(
        409,
        "MONOTONIC_CURSOR_REGRESSION",
        `Cursor token "${input.cursorToken}" regresses behind current cursor "${existing.cursorToken}".`,
        {
          currentCursorToken: existing.cursorToken,
          attemptedCursorToken: input.cursorToken,
        },
      );
    }

    const nextDocs =
      input.documents !== undefined
        ? this.prepareDocuments(input.documents, actor.teamId)
        : existing.payloadJson.documents;

    const nextPayload: SearchCheckpointPayload = {
      ...existing.payloadJson,
      documents: nextDocs,
      rrfK: input.rrfK ?? existing.payloadJson.rrfK,
      bm25K1: input.bm25K1 ?? existing.payloadJson.bm25K1,
      bm25B: input.bm25B ?? existing.payloadJson.bm25B,
      quantizationBits: 8,
      lexicalWeight: input.lexicalWeight ?? existing.payloadJson.lexicalWeight,
      vectorWeight: input.vectorWeight ?? existing.payloadJson.vectorWeight,
    };

    const nextStatus = input.status ?? existing.status;
    const nextVersion = existing.version + 1;
    const nextIndexedDocCount = nextDocs.length;

    const auditChecksum = computeCheckpointAuditChecksum({
      teamId: existing.teamId,
      idempotencyKey: existing.idempotencyKey,
      indexName: existing.indexName,
      cursorToken: nextCursorToken,
      indexedDocCount: nextIndexedDocCount,
      status: nextStatus,
      version: nextVersion,
      payloadJson: nextPayload,
    });

    const updated = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.updateOptimistic(
        actor.teamId,
        existing.id,
        input.expectedVersion,
        {
          cursorToken: nextCursorToken,
          indexedDocCount: nextIndexedDocCount,
          status: nextStatus,
          version: nextVersion,
          auditChecksum,
          payloadJson: nextPayload,
        },
      ),
    );

    if (!updated) {
      throw new HybridSearchError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating checkpoint "${existing.id}".`,
        { expectedVersion: input.expectedVersion },
      );
    }

    const event = this.buildCloudEvent("checkpoint.updated", {
      teamId: updated.teamId,
      indexName: updated.indexName,
      checkpointId: updated.id,
      cursorToken: updated.cursorToken,
      indexedDocCount: updated.indexedDocCount,
      version: updated.version,
      actorUserId: actor.userId,
      auditChecksum: updated.auditChecksum,
    });

    return {
      checkpoint: updated,
      idempotencyReplay: false,
      event,
    };
  }

  async deleteCheckpoint(
    actor: AuthenticatedTeamContext,
    id: string,
  ): Promise<CheckpointDeleteResult> {
    this.enforceTenantGuards(actor.teamId);

    const existing = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.findById(actor.teamId, id),
    );
    if (!existing) {
      throw new HybridSearchError(
        404,
        "CHECKPOINT_NOT_FOUND",
        `Search sync checkpoint "${id}" was not found for team "${actor.teamId}".`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(actor.teamId, () =>
      this.repository.delete(actor.teamId, id),
    );
    if (!deleted) {
      throw new HybridSearchError(
        404,
        "CHECKPOINT_NOT_FOUND",
        `Search sync checkpoint "${id}" could not be deleted because it no longer exists.`,
      );
    }

    const event = this.buildCloudEvent("checkpoint.deleted", {
      teamId: existing.teamId,
      indexName: existing.indexName,
      checkpointId: existing.id,
      cursorToken: existing.cursorToken,
      indexedDocCount: existing.indexedDocCount,
      version: existing.version,
      actorUserId: actor.userId,
      auditChecksum: existing.auditChecksum,
    });

    return {
      deleted: true,
      id: existing.id,
      teamId: existing.teamId,
      indexName: existing.indexName,
      event,
    };
  }
}

let defaultService: HybridSearchService | null = null;

export function getDefaultHybridSearchService(): HybridSearchService {
  if (!defaultService) {
    defaultService = new HybridSearchService();
  }
  return defaultService;
}
