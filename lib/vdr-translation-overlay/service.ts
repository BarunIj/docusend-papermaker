import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { computeOverlayAuditChecksum, computeTextIntegrityMac } from "./crypto";
import {
  PrismaVdrTranslationOverlayRepository,
  type VdrTranslationOverlayRepository,
} from "./repository";
import {
  FEATURE_ID,
  VDR_TRANSLATION_OVERLAY_EVENT_SOURCE,
  VDR_TRANSLATION_OVERLAY_EVENT_TYPE,
  type CreateOverlayInput,
  type GlossaryLockConfig,
  type ListOverlaysFilter,
  type OverlayListResult,
  type OverlayMutationResult,
  type OverlayRenderMetadata,
  type UpdateOverlayStatusInput,
  type VdrTranslationOverlayPayload,
  type VdrTranslationOverlayRecord,
} from "./types";

export const UNOFFICIAL_TRANSLATION_BANNER_TEXT =
  "UNOFFICIAL TRANSLATION — FOR CONVENIENCE ONLY. ORIGINAL EXECUTED DOCUMENT GOVERNS." as const;

export class VdrOverlayServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "VdrOverlayServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Deterministically renders a non-destructive translation overlay with locked
 * M&A legal glossary terms applied. Longest source terms match first so
 * multi-word phrases (e.g. "Material Adverse Effect") take precedence over
 * shorter substrings. Always enforces unofficialBanner=true.
 */
export function renderGlossaryLockedOverlay(params: {
  sourceText: string;
  targetLocale: string;
  glossaryLock: GlossaryLockConfig;
  signingSecret?: string;
}): OverlayRenderMetadata {
  const { sourceText, targetLocale, glossaryLock, signingSecret } = params;
  const originalTextHash = computeTextIntegrityMac(sourceText, signingSecret);

  const sortedTerms = [...glossaryLock.lockedTerms].sort((a, b) => {
    const lenDiff = b.sourceTerm.length - a.sourceTerm.length;
    if (lenDiff !== 0) return lenDiff;
    return a.sourceTerm.localeCompare(b.sourceTerm);
  });

  // Use placeholder tokens during pass 1 to prevent cascading double-replacements.
  let workingText = sourceText;
  const appliedTerms: Array<{
    sourceTerm: string;
    lockedTranslation: string;
    occurrences: number;
  }> = [];
  const placeholderMap = new Map<string, string>();
  let placeholderIndex = 0;

  for (const term of sortedTerms) {
    const flags = term.caseSensitive ? "g" : "gi";
    const escaped = escapeRegExp(term.sourceTerm);
    const pattern = glossaryLock.enforceExactMatch
      ? new RegExp(
          `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
          `${flags}u`,
        )
      : new RegExp(escaped, flags);

    let occurrences = 0;
    const token = `__VDR_GLOSSARY_LOCK_${placeholderIndex++}__`;
    workingText = workingText.replace(pattern, () => {
      occurrences += 1;
      return token;
    });

    if (occurrences > 0) {
      placeholderMap.set(token, term.lockedTranslation);
      appliedTerms.push({
        sourceTerm: term.sourceTerm,
        lockedTranslation: term.lockedTranslation,
        occurrences,
      });
    }
  }

  for (const [token, lockedTranslation] of placeholderMap.entries()) {
    workingText = workingText.split(token).join(lockedTranslation);
  }

  const untranslatedTermsCount = Math.max(
    0,
    sortedTerms.length - appliedTerms.length,
  );

  return {
    originalTextHash,
    sourceCharCount: sourceText.length,
    renderedOverlayText: `[${targetLocale}] ${workingText}`,
    appliedTerms,
    untranslatedTermsCount,
    nonDestructive: true,
    unofficialBannerText: UNOFFICIAL_TRANSLATION_BANNER_TEXT,
    unofficialBannerEnforced: true,
    targetLocale,
  };
}

function buildOverlayEvent(
  action: "created" | "updated" | "deleted" | "idempotent_replay",
  teamId: string,
  documentId: string,
  overlayId: string,
  data: Record<string, unknown>,
): CloudEventEnvelope<Record<string, unknown>> {
  return createCloudEvent({
    type: VDR_TRANSLATION_OVERLAY_EVENT_TYPE,
    source: VDR_TRANSLATION_OVERLAY_EVENT_SOURCE,
    subject: `teams/${teamId}/documents/${documentId}/overlays/${overlayId}`,
    data: {
      featureId: FEATURE_ID,
      action,
      teamId,
      documentId,
      overlayId,
      unofficialBanner: true,
      ...data,
    },
  });
}

export interface VdrTranslationOverlayServiceOptions {
  repository?: VdrTranslationOverlayRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class VdrTranslationOverlayService {
  private readonly repository: VdrTranslationOverlayRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: VdrTranslationOverlayServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaVdrTranslationOverlayRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1);
    if (!decision.allowed) {
      throw new VdrOverlayServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new VdrOverlayServiceError(
        503,
        "CIRCUIT_OPEN",
        `VDR translation overlay circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  async listOverlays(filter: ListOverlaysFilter): Promise<OverlayListResult> {
    this.assertRateLimit(filter.teamId);

    if (this.circuitBreaker.isOpen(filter.teamId)) {
      return {
        items: [],
        degraded: true,
        reason: "CIRCUIT_OPEN",
      };
    }

    try {
      const items = await this.repository.list(filter);
      this.circuitBreaker.recordSuccess(filter.teamId);
      return {
        items: items.map((item) => ({
          ...item,
          // Always enforce unofficialBanner=true on egress.
          unofficialBanner: true,
        })),
        degraded: false,
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(filter.teamId);
      throw new VdrOverlayServiceError(
        503,
        "OVERLAY_STORE_UNAVAILABLE",
        error instanceof Error
          ? `Failed to list translation overlays: ${error.message}`
          : "Failed to list translation overlays.",
      );
    }
  }

  async createOverlay(
    input: CreateOverlayInput,
  ): Promise<OverlayMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    // Idempotency deduplication scoped strictly to tenant.
    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(input.teamId);
        return {
          record: { ...existing, unofficialBanner: true },
          idempotentReplay: true,
          event: buildOverlayEvent(
            "idempotent_replay",
            existing.teamId,
            existing.documentId,
            existing.id,
            {
              targetLocale: existing.targetLocale,
              status: existing.status,
              version: existing.version,
              auditChecksum: existing.auditChecksum,
            },
          ),
        };
      }
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }

    const render = renderGlossaryLockedOverlay({
      sourceText: input.sourceText,
      targetLocale: input.targetLocale,
      glossaryLock: input.glossaryLock,
      signingSecret: this.signingSecret,
    });

    const payloadJson: VdrTranslationOverlayPayload = {
      featureId: FEATURE_ID,
      documentId: input.documentId,
      targetLocale: input.targetLocale,
      sourceText: input.sourceText,
      render,
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };

    // Unofficial banner is ALWAYS enforced server-side regardless of caller input.
    const unofficialBanner = true;

    const auditChecksum = computeOverlayAuditChecksum(
      {
        featureId: FEATURE_ID,
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        targetLocale: input.targetLocale,
        glossaryLockJson: input.glossaryLock,
        unofficialBanner,
        status: "ACTIVE",
        version: 1,
        originalTextHash: render.originalTextHash,
        renderedOverlayText: render.renderedOverlayText,
      },
      this.signingSecret,
    );

    try {
      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        targetLocale: input.targetLocale,
        glossaryLockJson: input.glossaryLock,
        unofficialBanner,
        status: "ACTIVE",
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: input.createdByUserId,
      });
      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        record: { ...created, unofficialBanner: true },
        idempotentReplay: false,
        event: buildOverlayEvent(
          "created",
          created.teamId,
          created.documentId,
          created.id,
          {
            targetLocale: created.targetLocale,
            status: created.status,
            version: created.version,
            appliedTermsCount: render.appliedTerms.length,
            auditChecksum: created.auditChecksum,
          },
        ),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw new VdrOverlayServiceError(
        503,
        "OVERLAY_PERSIST_FAILED",
        error instanceof Error
          ? `Failed to create translation overlay: ${error.message}`
          : "Failed to create translation overlay.",
      );
    }
  }

  async updateOverlayStatus(
    input: UpdateOverlayStatusInput,
  ): Promise<OverlayMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository.findById(input.teamId, input.id);
    if (!existing) {
      throw new VdrOverlayServiceError(
        404,
        "OVERLAY_NOT_FOUND",
        `Translation overlay ${input.id} not found for team ${input.teamId}.`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new VdrOverlayServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
      );
    }

    const nextGlossaryLock = input.glossaryLock ?? existing.glossaryLockJson;
    const nextSourceText = input.sourceText ?? existing.payloadJson.sourceText;
    const nextRender =
      nextSourceText !== undefined
        ? renderGlossaryLockedOverlay({
            sourceText: nextSourceText,
            targetLocale: existing.targetLocale,
            glossaryLock: nextGlossaryLock,
            signingSecret: this.signingSecret,
          })
        : {
            ...existing.payloadJson.render,
            unofficialBannerText: UNOFFICIAL_TRANSLATION_BANNER_TEXT,
            unofficialBannerEnforced: true as const,
            nonDestructive: true as const,
          };

    const nextPayload: VdrTranslationOverlayPayload = {
      ...existing.payloadJson,
      ...(nextSourceText !== undefined ? { sourceText: nextSourceText } : {}),
      render: nextRender,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    };

    // Unofficial banner is ALWAYS enforced server-side.
    const unofficialBanner = true;
    const nextVersion = existing.version + 1;

    const auditChecksum = computeOverlayAuditChecksum(
      {
        featureId: FEATURE_ID,
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        documentId: existing.documentId,
        targetLocale: existing.targetLocale,
        glossaryLockJson: nextGlossaryLock,
        unofficialBanner,
        status: input.status,
        version: nextVersion,
        originalTextHash: nextRender.originalTextHash,
        renderedOverlayText: nextRender.renderedOverlayText,
      },
      this.signingSecret,
    );

    const updated = await this.repository.updateWithOptimisticLock({
      id: input.id,
      teamId: input.teamId,
      expectedVersion: input.expectedVersion,
      status: input.status,
      glossaryLockJson: nextGlossaryLock,
      unofficialBanner,
      auditChecksum,
      payloadJson: nextPayload,
    });

    if (!updated) {
      throw new VdrOverlayServiceError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating overlay ${input.id}.`,
      );
    }

    this.circuitBreaker.recordSuccess(input.teamId);

    return {
      record: { ...updated, unofficialBanner: true },
      idempotentReplay: false,
      event: buildOverlayEvent(
        "updated",
        updated.teamId,
        updated.documentId,
        updated.id,
        {
          targetLocale: updated.targetLocale,
          status: updated.status,
          version: updated.version,
          auditChecksum: updated.auditChecksum,
          updatedByUserId: input.updatedByUserId,
        },
      ),
    };
  }

  async deleteOverlay(
    teamId: string,
    id: string,
    deletedByUserId: string,
  ): Promise<{
    deleted: true;
    event: CloudEventEnvelope<Record<string, unknown>>;
  }> {
    this.assertRateLimit(teamId);
    this.assertCircuitClosed(teamId);

    const existing = await this.repository.findById(teamId, id);
    if (!existing) {
      throw new VdrOverlayServiceError(
        404,
        "OVERLAY_NOT_FOUND",
        `Translation overlay ${id} not found for team ${teamId}.`,
      );
    }

    const deleted = await this.repository.deleteById(teamId, id);
    if (!deleted) {
      throw new VdrOverlayServiceError(
        404,
        "OVERLAY_NOT_FOUND",
        `Translation overlay ${id} not found for team ${teamId}.`,
      );
    }

    this.circuitBreaker.recordSuccess(teamId);
    return {
      deleted: true,
      event: buildOverlayEvent("deleted", teamId, existing.documentId, id, {
        deletedByUserId,
        targetLocale: existing.targetLocale,
      }),
    };
  }
}

export function serializeOverlayRecord(record: VdrTranslationOverlayRecord) {
  return {
    ...record,
    unofficialBanner: true,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
