import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";

import { computeDeckAuditChecksum } from "./crypto";
import {
  PrismaPitchNarrationDeckRepository,
  type PitchNarrationDeckRepository,
} from "./repository";
import {
  PITCH_NARRATION_EVENT_SOURCE,
  PITCH_NARRATION_EVENT_TYPE,
  PITCH_NARRATION_FEATURE_ID,
  PITCH_NARRATION_STATUSES,
  PitchNarrationDeckError,
  type ActiveSlideResolution,
  type CreatePitchNarrationDeckInput,
  type CreatePitchNarrationDeckResult,
  type DeletePitchNarrationDeckInput,
  type DeletePitchNarrationDeckResult,
  type NarrationChapter,
  type PitchNarrationDeckCloudEvent,
  type PitchNarrationDeckDTO,
  type PitchNarrationDeckRecord,
  type PitchNarrationDeckStatus,
  type UpdatePitchNarrationDeckInput,
  type UpdatePitchNarrationDeckResult,
} from "./types";

export interface PitchNarrationDeckServiceOptions {
  repository?: PitchNarrationDeckRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  eventPublisher?: (
    event: PitchNarrationDeckCloudEvent,
  ) => void | Promise<void>;
  now?: () => number;
}

export function isHlsStreamUrl(mediaStreamUrl: string): boolean {
  try {
    const parsed = new URL(mediaStreamUrl);
    return parsed.pathname.toLowerCase().endsWith(".m3u8");
  } catch {
    return mediaStreamUrl.toLowerCase().includes(".m3u8");
  }
}

export function validateMonotonicChapters(
  chapters: NarrationChapter[],
): NarrationChapter[] {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    throw new PitchNarrationDeckError(
      400,
      "INVALID_CHAPTERS",
      "At least one narration chapter is required.",
    );
  }
  const normalized: NarrationChapter[] = [];
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (!Number.isInteger(ch.slideNumber) || ch.slideNumber < 1) {
      throw new PitchNarrationDeckError(
        400,
        "INVALID_CHAPTERS",
        `Chapter at index ${i} must have an integer slideNumber >= 1.`,
      );
    }
    if (!Number.isFinite(ch.startSeconds) || ch.startSeconds < 0) {
      throw new PitchNarrationDeckError(
        400,
        "INVALID_CHAPTERS",
        `Chapter at index ${i} must have a finite startSeconds >= 0.`,
      );
    }
    if (
      ch.endSeconds !== undefined &&
      (!Number.isFinite(ch.endSeconds) || ch.endSeconds <= ch.startSeconds)
    ) {
      throw new PitchNarrationDeckError(
        400,
        "INVALID_CHAPTERS",
        `Chapter at index ${i} must have endSeconds > startSeconds.`,
      );
    }
    if (i > 0) {
      const prev = normalized[i - 1];
      if (ch.startSeconds <= prev.startSeconds) {
        throw new PitchNarrationDeckError(
          400,
          "NON_MONOTONIC_CHAPTERS",
          `Chapter startSeconds must be strictly increasing (index ${i}).`,
        );
      }
      if (prev.endSeconds !== undefined && ch.startSeconds < prev.endSeconds) {
        throw new PitchNarrationDeckError(
          400,
          "OVERLAPPING_CHAPTERS",
          `Chapter at index ${i} overlaps previous chapter endSeconds.`,
        );
      }
    }
    normalized.push({
      slideNumber: ch.slideNumber,
      title: ch.title.trim(),
      startSeconds: ch.startSeconds,
      ...(ch.endSeconds !== undefined ? { endSeconds: ch.endSeconds } : {}),
    });
  }
  return normalized;
}

export function resolveActiveSlide(
  chapters: NarrationChapter[],
  positionSeconds: number,
): ActiveSlideResolution {
  if (!Number.isFinite(positionSeconds) || positionSeconds < 0) {
    throw new PitchNarrationDeckError(
      400,
      "INVALID_POSITION",
      "positionSeconds must be a non-negative finite number.",
    );
  }
  if (chapters.length === 0) {
    return {
      positionSeconds,
      chapterIndex: -1,
      slideNumber: null,
      activeChapter: null,
    };
  }
  if (positionSeconds < chapters[0].startSeconds) {
    return {
      positionSeconds,
      chapterIndex: -1,
      slideNumber: null,
      activeChapter: null,
    };
  }

  let matchedIndex = -1;
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (ch.startSeconds <= positionSeconds) {
      matchedIndex = i;
    } else {
      break;
    }
  }

  if (matchedIndex === -1) {
    return {
      positionSeconds,
      chapterIndex: -1,
      slideNumber: null,
      activeChapter: null,
    };
  }

  const candidate = chapters[matchedIndex];
  if (
    candidate.endSeconds !== undefined &&
    positionSeconds >= candidate.endSeconds
  ) {
    return {
      positionSeconds,
      chapterIndex: -1,
      slideNumber: null,
      activeChapter: null,
    };
  }

  return {
    positionSeconds,
    chapterIndex: matchedIndex,
    slideNumber: candidate.slideNumber,
    activeChapter: candidate,
  };
}

function parseStatus(raw: string): PitchNarrationDeckStatus {
  const upper = raw.toUpperCase();
  if ((PITCH_NARRATION_STATUSES as readonly string[]).includes(upper)) {
    return upper as PitchNarrationDeckStatus;
  }
  return "DEGRADED";
}

function parseChaptersFromJson(raw: unknown): NarrationChapter[] {
  if (!Array.isArray(raw)) return [];
  const parsed: NarrationChapter[] = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const slideNumber = Number(obj.slideNumber);
      const startSeconds = Number(obj.startSeconds);
      const title = typeof obj.title === "string" ? obj.title : "";
      if (
        Number.isInteger(slideNumber) &&
        slideNumber >= 1 &&
        Number.isFinite(startSeconds) &&
        startSeconds >= 0 &&
        title.length > 0
      ) {
        const entry: NarrationChapter = { slideNumber, title, startSeconds };
        if (obj.endSeconds !== undefined) {
          const endSeconds = Number(obj.endSeconds);
          if (Number.isFinite(endSeconds) && endSeconds > startSeconds) {
            entry.endSeconds = endSeconds;
          }
        }
        parsed.push(entry);
      }
    }
  }
  return parsed;
}

function parsePayloadFromJson(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function toDTO(record: PitchNarrationDeckRecord): PitchNarrationDeckDTO {
  const chapters = parseChaptersFromJson(record.chaptersJson);
  const payload = parsePayloadFromJson(record.payloadJson);
  return {
    id: record.id,
    featureId: PITCH_NARRATION_FEATURE_ID,
    teamId: record.teamId,
    idempotencyKey: record.idempotencyKey,
    documentId: record.documentId,
    mediaStreamUrl: record.mediaStreamUrl,
    isHlsStream: isHlsStreamUrl(record.mediaStreamUrl),
    chapters,
    watermarkedStream: record.watermarkedStream,
    status: parseStatus(record.status),
    version: record.version,
    auditChecksum: record.auditChecksum,
    payload,
    createdByUserId: record.createdByUserId,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function buildCloudEvent(
  action: "created" | "updated" | "deleted" | "degraded",
  dto: PitchNarrationDeckDTO,
): PitchNarrationDeckCloudEvent {
  return createCloudEvent({
    type: PITCH_NARRATION_EVENT_TYPE,
    source: PITCH_NARRATION_EVENT_SOURCE,
    subject: `team/${dto.teamId}/pitch-narration-deck/${dto.id}`,
    data: {
      featureId: PITCH_NARRATION_FEATURE_ID,
      action,
      teamId: dto.teamId,
      deckId: dto.id,
      documentId: dto.documentId,
      status: dto.status,
      version: dto.version,
      watermarkedStream: dto.watermarkedStream,
      chapterCount: dto.chapters.length,
      auditChecksum: dto.auditChecksum,
    },
  });
}

export class PitchNarrationDeckService {
  private readonly repository: PitchNarrationDeckRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly eventPublisher?: (
    event: PitchNarrationDeckCloudEvent,
  ) => void | Promise<void>;
  private readonly now: () => number;

  constructor(options: PitchNarrationDeckServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaPitchNarrationDeckRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.eventPublisher = options.eventPublisher;
    this.now = options.now ?? (() => Date.now());
  }

  private assertRateLimit(teamId: string): void {
    const result = this.rateLimiter.consume(teamId, 1, this.now());
    if (!result.allowed) {
      throw new PitchNarrationDeckError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry after ${result.retryAfterSec}s.`,
        result.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new PitchNarrationDeckError(
        503,
        "CIRCUIT_OPEN",
        `Circuit breaker is open for team ${teamId}. Please retry later.`,
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertCircuitClosed(teamId);
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof PitchNarrationDeckError) {
        if (error.httpStatus >= 500) {
          this.circuitBreaker.recordFailure(teamId, this.now());
        }
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  private async emitEvent(event: PitchNarrationDeckCloudEvent): Promise<void> {
    if (this.eventPublisher) {
      await this.eventPublisher(event);
    }
  }

  async list(
    teamId: string,
    documentId?: string,
  ): Promise<PitchNarrationDeckDTO[]> {
    this.assertRateLimit(teamId);
    const records = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.listByTeam(teamId, documentId),
    );
    return records
      .filter((record) => record.teamId === teamId)
      .map((record) => toDTO(record));
  }

  async getById(teamId: string, id: string): Promise<PitchNarrationDeckDTO> {
    this.assertRateLimit(teamId);
    const record = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findById(teamId, id),
    );
    if (!record || record.teamId !== teamId) {
      throw new PitchNarrationDeckError(
        404,
        "DECK_NOT_FOUND",
        `Pitch narration deck "${id}" was not found for this team.`,
      );
    }
    return toDTO(record);
  }

  async create(
    input: CreatePitchNarrationDeckInput,
    actorUserId: string,
  ): Promise<CreatePitchNarrationDeckResult> {
    this.assertRateLimit(input.teamId);
    const normalizedChapters = validateMonotonicChapters(input.chapters);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );
    if (existing) {
      if (existing.teamId !== input.teamId) {
        throw new PitchNarrationDeckError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Cross-tenant access denied.",
        );
      }
      return {
        deck: toDTO(existing),
        replayed: true,
        event: null,
      };
    }

    const watermarkedStream = input.watermarkedStream ?? true;
    const status: PitchNarrationDeckStatus = input.status ?? "READY";
    const payload = input.payload ?? {};
    const version = 1;

    const auditChecksum = computeDeckAuditChecksum(
      {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        mediaStreamUrl: input.mediaStreamUrl,
        chapters: normalizedChapters,
        watermarkedStream,
        status,
        version,
        payload,
      },
      this.signingSecret,
    );

    const created = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        mediaStreamUrl: input.mediaStreamUrl,
        chaptersJson: normalizedChapters,
        watermarkedStream,
        status,
        version,
        auditChecksum,
        payloadJson: payload,
        createdByUserId: actorUserId,
      }),
    );

    const dto = toDTO(created);
    const event = buildCloudEvent(
      dto.status === "DEGRADED" ? "degraded" : "created",
      dto,
    );
    await this.emitEvent(event);

    return {
      deck: dto,
      replayed: false,
      event,
    };
  }

  async update(
    input: UpdatePitchNarrationDeckInput,
  ): Promise<UpdatePitchNarrationDeckResult> {
    this.assertRateLimit(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing || existing.teamId !== input.teamId) {
      throw new PitchNarrationDeckError(
        404,
        "DECK_NOT_FOUND",
        `Pitch narration deck "${input.id}" was not found for this team.`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new PitchNarrationDeckError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
      );
    }

    const nextMediaStreamUrl = input.mediaStreamUrl ?? existing.mediaStreamUrl;
    const nextChapters =
      input.chapters !== undefined
        ? validateMonotonicChapters(input.chapters)
        : parseChaptersFromJson(existing.chaptersJson);
    const nextWatermarkedStream =
      input.watermarkedStream ?? existing.watermarkedStream;
    const nextStatus = input.status ?? parseStatus(existing.status);
    const nextPayload =
      input.payload !== undefined
        ? input.payload
        : parsePayloadFromJson(existing.payloadJson);
    const nextVersion = existing.version + 1;

    const auditChecksum = computeDeckAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        documentId: existing.documentId,
        mediaStreamUrl: nextMediaStreamUrl,
        chapters: nextChapters,
        watermarkedStream: nextWatermarkedStream,
        status: nextStatus,
        version: nextVersion,
        payload: nextPayload,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithOptimisticLock(
        input.teamId,
        input.id,
        input.expectedVersion,
        {
          ...(input.mediaStreamUrl !== undefined
            ? { mediaStreamUrl: nextMediaStreamUrl }
            : {}),
          ...(input.chapters !== undefined
            ? { chaptersJson: nextChapters }
            : {}),
          ...(input.watermarkedStream !== undefined
            ? { watermarkedStream: nextWatermarkedStream }
            : {}),
          ...(input.status !== undefined ? { status: nextStatus } : {}),
          version: nextVersion,
          auditChecksum,
          ...(input.payload !== undefined ? { payloadJson: nextPayload } : {}),
        },
      ),
    );

    if (!updated) {
      throw new PitchNarrationDeckError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict while updating pitch narration deck "${input.id}".`,
      );
    }

    const dto = toDTO(updated);
    const event = buildCloudEvent(
      dto.status === "DEGRADED" ? "degraded" : "updated",
      dto,
    );
    await this.emitEvent(event);

    return { deck: dto, event };
  }

  async delete(
    input: DeletePitchNarrationDeckInput,
  ): Promise<DeletePitchNarrationDeckResult> {
    this.assertRateLimit(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing || existing.teamId !== input.teamId) {
      throw new PitchNarrationDeckError(
        404,
        "DECK_NOT_FOUND",
        `Pitch narration deck "${input.id}" was not found for this team.`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.delete(input.teamId, input.id),
    );
    if (!deleted) {
      throw new PitchNarrationDeckError(
        404,
        "DECK_NOT_FOUND",
        `Pitch narration deck "${input.id}" could not be deleted.`,
      );
    }

    const dto = toDTO(existing);
    const event = buildCloudEvent("deleted", dto);
    await this.emitEvent(event);

    return {
      deleted: true,
      id: input.id,
      event,
    };
  }
}

export function createPitchNarrationDeckService(
  options?: PitchNarrationDeckServiceOptions,
): PitchNarrationDeckService {
  return new PitchNarrationDeckService(options);
}
