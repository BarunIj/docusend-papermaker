import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import { signQaThreadChecksum } from "./crypto";
import type { PageAnchoredQaRepository } from "./repository";
import {
  type CreateQaThreadInput,
  type DeleteQaThreadInput,
  type ListQaThreadsQuery,
  PAGE_ANCHORED_QA_EVENT_SOURCE,
  PAGE_ANCHORED_QA_EVENT_TYPE,
  type PageAnchorInput,
  PageAnchoredQaError,
  type QaThreadDeleteResult,
  type QaThreadMutationResult,
  type QaThreadRecord,
  type QaThreadStatus,
  type ResolvedPageAnchor,
  type UpdateQaThreadInput,
} from "./types";

export interface PageAnchoredQaServiceOptions {
  repository: PageAnchoredQaRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

/**
 * Resolves a page anchor using coordinate pinning first and falling back to
 * text-quote matching when coordinates are unavailable.
 */
export function resolvePageAnchor(
  anchor: PageAnchorInput,
  pageText?: string,
): ResolvedPageAnchor {
  const coords = anchor.coordinates ?? null;
  const quote = anchor.textQuote ?? null;

  if (coords && coords.width > 0 && coords.height > 0) {
    return {
      resolutionMode: "COORDINATE",
      coordinates: coords,
      textQuote: quote,
      fallbackUsed: false,
      matchedOffset:
        quote?.exact && pageText ? pageText.indexOf(quote.exact) : null,
    };
  }

  if (quote && quote.exact.trim().length > 0) {
    if (pageText !== undefined) {
      const idx = pageText.indexOf(quote.exact);
      if (idx === -1) {
        return {
          resolutionMode: "DEGRADED",
          coordinates: null,
          textQuote: quote,
          fallbackUsed: true,
          matchedOffset: null,
        };
      }
      return {
        resolutionMode: "TEXT_QUOTE_FALLBACK",
        coordinates: null,
        textQuote: quote,
        fallbackUsed: true,
        matchedOffset: idx,
      };
    }

    return {
      resolutionMode: "TEXT_QUOTE_FALLBACK",
      coordinates: null,
      textQuote: quote,
      fallbackUsed: true,
      matchedOffset: null,
    };
  }

  return {
    resolutionMode: "DEGRADED",
    coordinates: null,
    textQuote: null,
    fallbackUsed: true,
    matchedOffset: null,
  };
}

function isPrismaUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { code?: string }).code === "P2002";
}

function isPrivilegedTeamRole(role: AuthenticatedTeamContext["role"]): boolean {
  return role === "ADMIN" || role === "MANAGER";
}

function assertTenantMatch(
  auth: AuthenticatedTeamContext,
  requestedTeamId: string,
): void {
  if (auth.teamId !== requestedTeamId) {
    throw new PageAnchoredQaError(
      403,
      "TENANT_ISOLATION_VIOLATION",
      "Forbidden: requested teamId does not match authenticated team context.",
    );
  }
}

function assertBidderGroupAccess(
  auth: AuthenticatedTeamContext,
  recordBidderGroupId: string,
  requestedBidderGroupId?: string,
): void {
  if (
    requestedBidderGroupId !== undefined &&
    recordBidderGroupId !== requestedBidderGroupId
  ) {
    throw new PageAnchoredQaError(
      403,
      "CROSS_BIDDER_ACCESS_DENIED",
      "Forbidden: bidder-isolated thread belongs to a different bidderGroupId.",
    );
  }
  if (!isPrivilegedTeamRole(auth.role) && !requestedBidderGroupId) {
    throw new PageAnchoredQaError(
      403,
      "BIDDER_GROUP_REQUIRED",
      "Forbidden: bidderGroupId is required to access bidder-isolated threads.",
    );
  }
}

export class PageAnchoredQaService {
  private readonly repository: PageAnchoredQaRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: PageAnchoredQaServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private guardResilience(teamId: string): void {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new PageAnchoredQaError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Service temporarily degraded: circuit breaker is open for this tenant.",
      );
    }

    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new PageAnchoredQaError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded. Retry after ${rate.retryAfterSec}s.`,
        rate.retryAfterSec,
      );
    }
  }

  private async runWithBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (!(err instanceof PageAnchoredQaError) || err.httpStatus >= 500) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw err;
    }
  }

  async listThreads(
    auth: AuthenticatedTeamContext,
    query: ListQaThreadsQuery,
  ): Promise<QaThreadRecord[]> {
    assertTenantMatch(auth, query.teamId);
    this.guardResilience(query.teamId);

    if (!isPrivilegedTeamRole(auth.role) && !query.bidderGroupId) {
      throw new PageAnchoredQaError(
        403,
        "BIDDER_GROUP_REQUIRED",
        "Forbidden: bidderGroupId filter is required for non-admin/manager access.",
      );
    }

    return this.runWithBreaker(query.teamId, async () => {
      const rows = await this.repository.list(query);
      if (query.bidderGroupId) {
        // Defense-in-depth strict bidder isolation filter
        return rows.filter(
          (row) =>
            row.teamId === auth.teamId &&
            row.bidderGroupId === query.bidderGroupId,
        );
      }
      return rows.filter((row) => row.teamId === auth.teamId);
    });
  }

  async createThread(
    auth: AuthenticatedTeamContext,
    input: CreateQaThreadInput,
  ): Promise<QaThreadMutationResult> {
    assertTenantMatch(auth, input.teamId);
    this.guardResilience(input.teamId);

    return this.runWithBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        if (existing.bidderGroupId !== input.bidderGroupId) {
          throw new PageAnchoredQaError(
            403,
            "CROSS_BIDDER_ACCESS_DENIED",
            "Forbidden: idempotencyKey is already bound to a different bidderGroupId.",
          );
        }
        return {
          thread: existing,
          event: createCloudEvent({
            type: PAGE_ANCHORED_QA_EVENT_TYPE,
            source: PAGE_ANCHORED_QA_EVENT_SOURCE,
            subject: existing.id,
            data: {
              teamId: existing.teamId,
              documentId: existing.documentId,
              bidderGroupId: existing.bidderGroupId,
              pageNumber: existing.pageNumber,
              status: existing.status,
              version: existing.version,
              idempotentReplay: true,
            },
          }),
          idempotentReplay: true,
          degraded: existing.status === "DEGRADED",
        };
      }

      const resolvedAnchor = resolvePageAnchor(input.anchor, input.pageText);
      const status: QaThreadStatus =
        resolvedAnchor.resolutionMode === "DEGRADED" ? "DEGRADED" : "OPEN";

      const anchorJson: Record<string, unknown> = {
        ...resolvedAnchor,
      };

      const auditChecksum = signQaThreadChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          bidderGroupId: input.bidderGroupId,
          pageNumber: input.pageNumber,
          anchorJson,
          questionText: input.questionText,
          status,
          version: 1,
          createdByUserId: auth.userId,
        },
        this.signingSecret,
      );

      const payloadJson: Record<string, unknown> = {
        ...(input.metadata ?? {}),
        resolutionMode: resolvedAnchor.resolutionMode,
        fallbackUsed: resolvedAnchor.fallbackUsed,
      };

      let created: QaThreadRecord;
      try {
        created = await this.repository.create({
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          bidderGroupId: input.bidderGroupId,
          pageNumber: input.pageNumber,
          anchorJson,
          questionText: input.questionText,
          status,
          version: 1,
          auditChecksum,
          payloadJson,
          createdByUserId: auth.userId,
        });
      } catch (err) {
        if (isPrismaUniqueViolation(err)) {
          const raced = await this.repository.findByIdempotencyKey(
            input.teamId,
            input.idempotencyKey,
          );
          if (raced) {
            if (raced.bidderGroupId !== input.bidderGroupId) {
              throw new PageAnchoredQaError(
                403,
                "CROSS_BIDDER_ACCESS_DENIED",
                "Forbidden: idempotencyKey is already bound to a different bidderGroupId.",
              );
            }
            return {
              thread: raced,
              event: createCloudEvent({
                type: PAGE_ANCHORED_QA_EVENT_TYPE,
                source: PAGE_ANCHORED_QA_EVENT_SOURCE,
                subject: raced.id,
                data: {
                  teamId: raced.teamId,
                  documentId: raced.documentId,
                  bidderGroupId: raced.bidderGroupId,
                  pageNumber: raced.pageNumber,
                  status: raced.status,
                  version: raced.version,
                  idempotentReplay: true,
                },
              }),
              idempotentReplay: true,
              degraded: raced.status === "DEGRADED",
            };
          }
        }
        throw err;
      }

      return {
        thread: created,
        event: createCloudEvent({
          type: PAGE_ANCHORED_QA_EVENT_TYPE,
          source: PAGE_ANCHORED_QA_EVENT_SOURCE,
          subject: created.id,
          data: {
            teamId: created.teamId,
            documentId: created.documentId,
            bidderGroupId: created.bidderGroupId,
            pageNumber: created.pageNumber,
            status: created.status,
            version: created.version,
            resolutionMode: resolvedAnchor.resolutionMode,
            idempotentReplay: false,
          },
        }),
        idempotentReplay: false,
        degraded: status === "DEGRADED",
      };
    });
  }

  async updateThread(
    auth: AuthenticatedTeamContext,
    input: UpdateQaThreadInput,
  ): Promise<QaThreadMutationResult> {
    assertTenantMatch(auth, input.teamId);
    this.guardResilience(input.teamId);

    return this.runWithBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new PageAnchoredQaError(
          404,
          "THREAD_NOT_FOUND",
          "Page-anchored Q&A thread not found.",
        );
      }

      assertBidderGroupAccess(
        auth,
        existing.bidderGroupId,
        input.bidderGroupId,
      );

      if (existing.version !== input.expectedVersion) {
        throw new PageAnchoredQaError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
        );
      }

      const nextAnchorJson: Record<string, unknown> = input.anchor
        ? { ...resolvePageAnchor(input.anchor, input.pageText) }
        : existing.anchorJson;

      const nextQuestionText = input.questionText ?? existing.questionText;
      const nextStatus: QaThreadStatus = input.status ?? existing.status;
      const nextVersion = existing.version + 1;

      const nextPayloadJson: Record<string, unknown> = {
        ...existing.payloadJson,
        ...(input.metadata ?? {}),
        ...(input.answerText !== undefined
          ? { answerText: input.answerText, answeredByUserId: auth.userId }
          : {}),
      };

      const answerText =
        typeof nextPayloadJson.answerText === "string"
          ? nextPayloadJson.answerText
          : undefined;

      const nextChecksum = signQaThreadChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          documentId: existing.documentId,
          bidderGroupId: existing.bidderGroupId,
          pageNumber: existing.pageNumber,
          anchorJson: nextAnchorJson,
          questionText: nextQuestionText,
          status: nextStatus,
          version: nextVersion,
          createdByUserId: existing.createdByUserId,
          answerText,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateOptimistic({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        questionText: nextQuestionText,
        anchorJson: nextAnchorJson,
        auditChecksum: nextChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new PageAnchoredQaError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict while updating thread ${existing.id}.`,
        );
      }

      return {
        thread: updated,
        event: createCloudEvent({
          type: PAGE_ANCHORED_QA_EVENT_TYPE,
          source: PAGE_ANCHORED_QA_EVENT_SOURCE,
          subject: updated.id,
          data: {
            teamId: updated.teamId,
            documentId: updated.documentId,
            bidderGroupId: updated.bidderGroupId,
            pageNumber: updated.pageNumber,
            status: updated.status,
            version: updated.version,
          },
        }),
        idempotentReplay: false,
        degraded: updated.status === "DEGRADED",
      };
    });
  }

  async deleteThread(
    auth: AuthenticatedTeamContext,
    input: DeleteQaThreadInput,
  ): Promise<QaThreadDeleteResult> {
    assertTenantMatch(auth, input.teamId);
    this.guardResilience(input.teamId);

    return this.runWithBreaker(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new PageAnchoredQaError(
          404,
          "THREAD_NOT_FOUND",
          "Page-anchored Q&A thread not found.",
        );
      }

      assertBidderGroupAccess(
        auth,
        existing.bidderGroupId,
        input.bidderGroupId,
      );

      const deleted = await this.repository.deleteById(input.teamId, input.id);
      if (!deleted) {
        throw new PageAnchoredQaError(
          404,
          "THREAD_NOT_FOUND",
          "Page-anchored Q&A thread not found.",
        );
      }

      return {
        deletedId: existing.id,
        teamId: existing.teamId,
        bidderGroupId: existing.bidderGroupId,
        event: createCloudEvent({
          type: PAGE_ANCHORED_QA_EVENT_TYPE,
          source: PAGE_ANCHORED_QA_EVENT_SOURCE,
          subject: existing.id,
          data: {
            teamId: existing.teamId,
            documentId: existing.documentId,
            bidderGroupId: existing.bidderGroupId,
            deleted: true,
          },
        }),
      };
    });
  }
}
