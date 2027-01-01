import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
  type SseProgressFrame,
} from "@/lib/api/v2/docusend-env";
import {
  buildR38TeaserSummary,
  computeBundleChecksumHex,
  computeUsageEventHash,
  generatePipelineUuid,
  normalizeLinkSlug,
  PITCH_PUBLISH_SECRET_ENV_VARS,
  resolvePitchPublishSecret,
  signRevisionEnvelope,
  verifyRevisionSignature,
} from "./crypto";
import type {
  AtomicSwapInput,
  DeletePipelineInput,
  PitchPublishPipelineRecord,
  PitchPublishRepository,
  PitchPublishRevisionEntry,
  PitchPublishUsageEventRecord,
  PublishPipelineInput,
  RollbackRevisionInput,
  UpdateMetadataInput,
} from "./types";
import { PitchPublishPipelineError } from "./types";

const CLOUD_EVENT_SOURCE = "/api/v2/docusend_papermaker/pitch-publish-pipeline";

export interface PitchPublishPipelineServiceOptions {
  repository: PitchPublishRepository;
  now?: () => number;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  secretEnvVars?: string[];
}

export interface PublishResult {
  pipeline: PitchPublishPipelineRecord;
  cloudEvent: CloudEventEnvelope;
  sseFrames: SseProgressFrame[];
  idempotentReplay: boolean;
  usageEvent: PitchPublishUsageEventRecord | null;
}

export interface ListPipelinesResult {
  pipelines: PitchPublishPipelineRecord[];
  degraded: boolean;
  rateLimitRemaining: number;
}

export interface DeletePipelineResult {
  deleted: boolean;
  pipelineId: string;
  purgedUsageEvents: number;
  cloudEvent: CloudEventEnvelope;
}

function parseRevisionHistory(raw: unknown): PitchPublishRevisionEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw as PitchPublishRevisionEntry[];
}

function buildSseFrames(
  pipeline: PitchPublishPipelineRecord,
  cloudEvent: CloudEventEnvelope,
  stageEvent: "published" | "swapped" | "rolled_back",
): SseProgressFrame[] {
  return [
    {
      event: "pipeline.validated",
      data: {
        pipelineId: pipeline.id,
        teamId: pipeline.teamId,
        linkSlug: pipeline.linkSlug,
        revision: pipeline.activeRevision,
      },
    },
    {
      event: "pipeline.checksummed",
      data: {
        pipelineId: pipeline.id,
        bundleChecksumHex: pipeline.bundleChecksumHex,
        teaserSummary: pipeline.teaserSummary,
      },
    },
    {
      event: `pipeline.${stageEvent}`,
      data: {
        cloudEventId: cloudEvent.id,
        specversion: cloudEvent.specversion,
        type: cloudEvent.type,
        linkSlug: pipeline.linkSlug,
        activeRevision: pipeline.activeRevision,
        version: pipeline.version,
      },
    },
    {
      event: "pipeline.complete",
      data: {
        pipelineId: pipeline.id,
        linkSlug: pipeline.linkSlug,
        activeRevision: pipeline.activeRevision,
        status: pipeline.status,
      },
    },
  ];
}

export class PitchPublishPipelineService {
  private readonly repository: PitchPublishRepository;
  private readonly now: () => number;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly secretEnvVars: string[];
  private readonly degradedTenants = new Set<string>();

  constructor(options: PitchPublishPipelineServiceOptions) {
    this.repository = options.repository;
    this.now = options.now ?? (() => Date.now());
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.secretEnvVars = options.secretEnvVars ?? PITCH_PUBLISH_SECRET_ENV_VARS;
  }

  markTenantDegraded(teamId: string): void {
    this.degradedTenants.add(teamId);
  }

  clearTenantDegraded(teamId: string): void {
    this.degradedTenants.delete(teamId);
  }

  isTenantDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  recordUpstreamFailure(teamId: string): boolean {
    const opened = this.circuitBreaker.recordFailure(teamId, this.now());
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    return opened;
  }

  recordUpstreamSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  resetResilienceState(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
    if (teamId) {
      this.degradedTenants.delete(teamId);
    } else {
      this.degradedTenants.clear();
    }
  }

  private enforceGuards(teamId: string, cost = 1): number {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new PitchPublishPipelineError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Publish pipeline is temporarily unavailable for this tenant (circuit breaker open).",
      );
    }
    const rate = this.rateLimiter.consume(teamId, cost, nowMs);
    if (!rate.allowed) {
      throw new PitchPublishPipelineError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for tenant. Retry after ${rate.retryAfterSec}s.`,
        { retryAfterSec: rate.retryAfterSec },
      );
    }
    return rate.remaining;
  }

  private resolveSecret(): string {
    return resolvePitchPublishSecret(this.secretEnvVars);
  }

  async listPipelines(
    teamId: string,
    options?: { dataroomId?: string; status?: string; limit?: number },
  ): Promise<ListPipelinesResult> {
    const rateLimitRemaining = this.enforceGuards(teamId, 1);
    const pipelines = await this.repository.listByTeam(teamId, options);
    this.recordUpstreamSuccess(teamId);
    return {
      pipelines,
      degraded: this.degradedTenants.has(teamId),
      rateLimitRemaining,
    };
  }

  async getPipelineById(
    teamId: string,
    pipelineId: string,
  ): Promise<PitchPublishPipelineRecord> {
    this.enforceGuards(teamId, 1);
    const pipeline = await this.repository.findById(teamId, pipelineId);
    if (!pipeline) {
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }
    return pipeline;
  }

  async listUsageEvents(
    teamId: string,
    pipelineId: string,
  ): Promise<PitchPublishUsageEventRecord[]> {
    this.enforceGuards(teamId, 1);
    const pipeline = await this.repository.findById(teamId, pipelineId);
    if (!pipeline) {
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }
    return this.repository.listUsageEventsByPipeline(teamId, pipelineId);
  }

  async publishPipeline(input: PublishPipelineInput): Promise<PublishResult> {
    this.enforceGuards(input.teamId, 2);
    const secret = this.resolveSecret();

    const normalizedKey = input.idempotencyKey?.trim() || null;
    if (normalizedKey) {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        normalizedKey,
      );
      if (existing && existing.deletedAt === null) {
        const replayEvent = createCloudEvent({
          type: "com.docusend.pitch_publish.replayed.v1",
          source: CLOUD_EVENT_SOURCE,
          subject: `${existing.teamId}/${existing.linkSlug}`,
          data: {
            pipelineId: existing.id,
            teamId: existing.teamId,
            dataroomId: existing.dataroomId,
            linkSlug: existing.linkSlug,
            activeRevision: existing.activeRevision,
            bundleChecksumHex: existing.bundleChecksumHex,
            idempotentReplay: true,
          },
        });
        return {
          pipeline: existing,
          cloudEvent: replayEvent,
          sseFrames: buildSseFrames(existing, replayEvent, "published"),
          idempotentReplay: true,
          usageEvent: null,
        };
      }
    }

    const linkSlug = normalizeLinkSlug(input.title, input.linkSlug);
    const sourceTool = input.sourceTool ?? "PRESENTON";
    const revision = 1;
    const bundleChecksumHex = computeBundleChecksumHex(input.bundlePayload);
    const teaserSummary = buildR38TeaserSummary({
      title: input.title,
      sourceTool,
      revision,
      bundleChecksumHex,
      teaserHighlight: input.teaserHighlight,
    });
    const signatureHex = signRevisionEnvelope(
      {
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        linkSlug,
        revision,
        bundleChecksumHex,
        action: "INITIAL_PUBLISH",
      },
      secret,
    );
    const nowIso = new Date(this.now()).toISOString();
    const initialRevision: PitchPublishRevisionEntry = {
      revision,
      revisionId: generatePipelineUuid(),
      bundleChecksumHex,
      signatureHex,
      title: input.title.trim(),
      teaserSummary,
      sourceTool,
      action: "INITIAL_PUBLISH",
      publishedBy: input.actorId,
      publishedAt: nowIso,
    };

    try {
      const pipeline = await this.repository.createPipeline({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        linkSlug,
        title: input.title.trim(),
        sourceTool,
        status: this.degradedTenants.has(input.teamId)
          ? "DEGRADED"
          : "PUBLISHED",
        activeRevision: revision,
        bundleChecksumHex,
        teaserSummary,
        revisionHistoryJson: [initialRevision],
        idempotencyKey: normalizedKey,
      });

      const usageKey = normalizedKey
        ? `${normalizedKey}:INITIAL_PUBLISH`
        : `pub:${pipeline.id}:r${revision}:${generatePipelineUuid()}`;
      const metadataJson = {
        linkSlug: pipeline.linkSlug,
        dataroomId: pipeline.dataroomId,
        revision,
        sourceTool,
        bundleChecksumHex,
      };
      const usageEvent = await this.repository.recordUsageEvent({
        teamId: input.teamId,
        pipelineId: pipeline.id,
        actorId: input.actorId,
        eventType: "INITIAL_PUBLISH",
        units: 1,
        idempotencyKey: usageKey,
        eventHash: computeUsageEventHash({
          teamId: input.teamId,
          pipelineId: pipeline.id,
          actorId: input.actorId,
          eventType: "INITIAL_PUBLISH",
          units: 1,
          idempotencyKey: usageKey,
          timestampIso: nowIso,
          metadataJson,
        }),
        metadataJson,
      });

      const cloudEvent = createCloudEvent({
        type: "com.docusend.pitch_publish.published.v1",
        source: CLOUD_EVENT_SOURCE,
        subject: `${pipeline.teamId}/${pipeline.linkSlug}`,
        data: {
          pipelineId: pipeline.id,
          teamId: pipeline.teamId,
          dataroomId: pipeline.dataroomId,
          linkSlug: pipeline.linkSlug,
          activeRevision: pipeline.activeRevision,
          bundleChecksumHex: pipeline.bundleChecksumHex,
          teaserSummary: pipeline.teaserSummary,
          sourceTool: pipeline.sourceTool,
          version: pipeline.version,
        },
      });

      this.recordUpstreamSuccess(input.teamId);
      return {
        pipeline,
        cloudEvent,
        sseFrames: buildSseFrames(pipeline, cloudEvent, "published"),
        idempotentReplay: false,
        usageEvent,
      };
    } catch (error) {
      if (!(error instanceof PitchPublishPipelineError)) {
        this.recordUpstreamFailure(input.teamId);
      }
      throw error;
    }
  }

  async atomicSwapRevision(input: AtomicSwapInput): Promise<PublishResult> {
    this.enforceGuards(input.teamId, 2);
    const secret = this.resolveSecret();

    const existing = await this.repository.findById(
      input.teamId,
      input.pipelineId,
    );
    if (!existing) {
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }

    if (input.idempotencyKey?.trim()) {
      const priorEvent = await this.repository.findUsageEventByIdempotencyKey(
        input.teamId,
        `${input.idempotencyKey.trim()}:ATOMIC_SWAP`,
      );
      if (priorEvent) {
        const replayEvent = createCloudEvent({
          type: "com.docusend.pitch_publish.swap_replayed.v1",
          source: CLOUD_EVENT_SOURCE,
          subject: `${existing.teamId}/${existing.linkSlug}`,
          data: {
            pipelineId: existing.id,
            linkSlug: existing.linkSlug,
            activeRevision: existing.activeRevision,
            bundleChecksumHex: existing.bundleChecksumHex,
            idempotentReplay: true,
          },
        });
        return {
          pipeline: existing,
          cloudEvent: replayEvent,
          sseFrames: buildSseFrames(existing, replayEvent, "swapped"),
          idempotentReplay: true,
          usageEvent: priorEvent,
        };
      }
    }

    if (existing.version !== input.expectedVersion) {
      throw new PitchPublishPipelineError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, current is ${existing.version}.`,
      );
    }

    const nextRevision = existing.activeRevision + 1;
    const nextTitle = input.title?.trim() || existing.title;
    const nextSourceTool = input.sourceTool ?? existing.sourceTool;
    const nextChecksum = computeBundleChecksumHex(input.bundlePayload);
    const nextTeaser = buildR38TeaserSummary({
      title: nextTitle,
      sourceTool: nextSourceTool,
      revision: nextRevision,
      bundleChecksumHex: nextChecksum,
      teaserHighlight: input.teaserHighlight,
    });
    const signatureHex = signRevisionEnvelope(
      {
        teamId: existing.teamId,
        dataroomId: existing.dataroomId,
        linkSlug: existing.linkSlug, // Immutable slug preserved across atomic swap
        revision: nextRevision,
        bundleChecksumHex: nextChecksum,
        action: "ATOMIC_SWAP",
      },
      secret,
    );
    const nowIso = new Date(this.now()).toISOString();
    const history = parseRevisionHistory(existing.revisionHistoryJson);
    const nextEntry: PitchPublishRevisionEntry = {
      revision: nextRevision,
      revisionId: generatePipelineUuid(),
      bundleChecksumHex: nextChecksum,
      signatureHex,
      title: nextTitle,
      teaserSummary: nextTeaser,
      sourceTool: nextSourceTool,
      action: "ATOMIC_SWAP",
      publishedBy: input.actorId,
      publishedAt: nowIso,
    };

    const updated = await this.repository.updatePipelineWithOptimisticLock(
      input.teamId,
      existing.id,
      input.expectedVersion,
      {
        title: nextTitle,
        sourceTool: nextSourceTool,
        status: this.degradedTenants.has(input.teamId)
          ? "DEGRADED"
          : "PUBLISHED",
        activeRevision: nextRevision,
        bundleChecksumHex: nextChecksum,
        teaserSummary: nextTeaser,
        revisionHistoryJson: [...history, nextEntry],
      },
    );

    if (!updated) {
      throw new PitchPublishPipelineError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Concurrent modification detected during atomic revision swap.",
      );
    }

    const usageKey = input.idempotencyKey?.trim()
      ? `${input.idempotencyKey.trim()}:ATOMIC_SWAP`
      : `swap:${updated.id}:r${nextRevision}:${generatePipelineUuid()}`;
    const metadataJson = {
      linkSlug: updated.linkSlug,
      previousRevision: existing.activeRevision,
      activeRevision: updated.activeRevision,
      previousChecksumHex: existing.bundleChecksumHex,
      bundleChecksumHex: updated.bundleChecksumHex,
    };
    const usageEvent = await this.repository.recordUsageEvent({
      teamId: input.teamId,
      pipelineId: updated.id,
      actorId: input.actorId,
      eventType: "ATOMIC_SWAP",
      units: 1,
      idempotencyKey: usageKey,
      eventHash: computeUsageEventHash({
        teamId: input.teamId,
        pipelineId: updated.id,
        actorId: input.actorId,
        eventType: "ATOMIC_SWAP",
        units: 1,
        idempotencyKey: usageKey,
        timestampIso: nowIso,
        metadataJson,
      }),
      metadataJson,
    });

    const cloudEvent = createCloudEvent({
      type: "com.docusend.pitch_publish.atomic_swap.v1",
      source: CLOUD_EVENT_SOURCE,
      subject: `${updated.teamId}/${updated.linkSlug}`,
      data: {
        pipelineId: updated.id,
        linkSlug: updated.linkSlug,
        previousRevision: existing.activeRevision,
        activeRevision: updated.activeRevision,
        bundleChecksumHex: updated.bundleChecksumHex,
        teaserSummary: updated.teaserSummary,
        version: updated.version,
      },
    });

    this.recordUpstreamSuccess(input.teamId);
    return {
      pipeline: updated,
      cloudEvent,
      sseFrames: buildSseFrames(updated, cloudEvent, "swapped"),
      idempotentReplay: false,
      usageEvent,
    };
  }

  async rollbackRevision(input: RollbackRevisionInput): Promise<PublishResult> {
    this.enforceGuards(input.teamId, 2);
    const secret = this.resolveSecret();

    const existing = await this.repository.findById(
      input.teamId,
      input.pipelineId,
    );
    if (!existing) {
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new PitchPublishPipelineError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, current is ${existing.version}.`,
      );
    }

    const history = parseRevisionHistory(existing.revisionHistoryJson);
    const target = history.find(
      (entry) => entry.revision === input.targetRevision,
    );
    if (!target) {
      throw new PitchPublishPipelineError(
        404,
        "REVISION_NOT_FOUND",
        `Revision ${input.targetRevision} not found in revision history.`,
      );
    }

    const signatureValid = verifyRevisionSignature(
      {
        teamId: existing.teamId,
        dataroomId: existing.dataroomId,
        linkSlug: existing.linkSlug,
        revision: target.revision,
        bundleChecksumHex: target.bundleChecksumHex,
        action: target.action,
      },
      target.signatureHex,
      secret,
    );
    if (!signatureValid) {
      throw new PitchPublishPipelineError(
        409,
        "REVISION_SIGNATURE_INVALID",
        `Target revision ${input.targetRevision} failed HMAC integrity verification.`,
      );
    }

    const nextRevision = existing.activeRevision + 1;
    const nowIso = new Date(this.now()).toISOString();
    const rollbackSignature = signRevisionEnvelope(
      {
        teamId: existing.teamId,
        dataroomId: existing.dataroomId,
        linkSlug: existing.linkSlug,
        revision: nextRevision,
        bundleChecksumHex: target.bundleChecksumHex,
        action: "ROLLBACK",
      },
      secret,
    );
    const rollbackEntry: PitchPublishRevisionEntry = {
      revision: nextRevision,
      revisionId: generatePipelineUuid(),
      bundleChecksumHex: target.bundleChecksumHex,
      signatureHex: rollbackSignature,
      title: target.title,
      teaserSummary: target.teaserSummary,
      sourceTool: target.sourceTool,
      action: "ROLLBACK",
      publishedBy: input.actorId,
      publishedAt: nowIso,
      restoredFromRevision: target.revision,
    };

    const updated = await this.repository.updatePipelineWithOptimisticLock(
      input.teamId,
      existing.id,
      input.expectedVersion,
      {
        title: target.title,
        sourceTool: target.sourceTool,
        status: "ROLLED_BACK",
        activeRevision: nextRevision,
        bundleChecksumHex: target.bundleChecksumHex,
        teaserSummary: target.teaserSummary,
        revisionHistoryJson: [...history, rollbackEntry],
      },
    );

    if (!updated) {
      throw new PitchPublishPipelineError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Concurrent modification detected during revision rollback.",
      );
    }

    const usageKey = input.idempotencyKey?.trim()
      ? `${input.idempotencyKey.trim()}:ROLLBACK`
      : `rb:${updated.id}:r${nextRevision}:${generatePipelineUuid()}`;
    const metadataJson = {
      linkSlug: updated.linkSlug,
      restoredFromRevision: target.revision,
      activeRevision: updated.activeRevision,
      bundleChecksumHex: updated.bundleChecksumHex,
    };
    const usageEvent = await this.repository.recordUsageEvent({
      teamId: input.teamId,
      pipelineId: updated.id,
      actorId: input.actorId,
      eventType: "ROLLBACK",
      units: 1,
      idempotencyKey: usageKey,
      eventHash: computeUsageEventHash({
        teamId: input.teamId,
        pipelineId: updated.id,
        actorId: input.actorId,
        eventType: "ROLLBACK",
        units: 1,
        idempotencyKey: usageKey,
        timestampIso: nowIso,
        metadataJson,
      }),
      metadataJson,
    });

    const cloudEvent = createCloudEvent({
      type: "com.docusend.pitch_publish.rolled_back.v1",
      source: CLOUD_EVENT_SOURCE,
      subject: `${updated.teamId}/${updated.linkSlug}`,
      data: {
        pipelineId: updated.id,
        linkSlug: updated.linkSlug,
        restoredFromRevision: target.revision,
        activeRevision: updated.activeRevision,
        bundleChecksumHex: updated.bundleChecksumHex,
        version: updated.version,
      },
    });

    this.recordUpstreamSuccess(input.teamId);
    return {
      pipeline: updated,
      cloudEvent,
      sseFrames: buildSseFrames(updated, cloudEvent, "rolled_back"),
      idempotentReplay: false,
      usageEvent,
    };
  }

  async updateMetadata(
    input: UpdateMetadataInput,
  ): Promise<PitchPublishPipelineRecord> {
    this.enforceGuards(input.teamId, 1);
    const existing = await this.repository.findById(
      input.teamId,
      input.pipelineId,
    );
    if (!existing) {
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }
    if (
      input.linkSlug !== undefined &&
      input.linkSlug.trim() !== existing.linkSlug
    ) {
      throw new PitchPublishPipelineError(
        400,
        "IMMUTABLE_LINK_SLUG",
        "linkSlug is immutable and cannot be changed after initial publish.",
      );
    }
    const updated = await this.repository.updatePipelineWithOptimisticLock(
      input.teamId,
      existing.id,
      input.expectedVersion,
      {
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.teaserSummary !== undefined
          ? { teaserSummary: input.teaserSummary.trim() }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      },
    );
    if (!updated) {
      throw new PitchPublishPipelineError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}.`,
      );
    }
    const nowIso = new Date(this.now()).toISOString();
    const usageKey = `meta:${updated.id}:v${updated.version}:${generatePipelineUuid()}`;
    const metadataJson = {
      linkSlug: updated.linkSlug,
      version: updated.version,
    };
    await this.repository.recordUsageEvent({
      teamId: input.teamId,
      pipelineId: updated.id,
      actorId: input.actorId,
      eventType: "METADATA_UPDATE",
      units: 1,
      idempotencyKey: usageKey,
      eventHash: computeUsageEventHash({
        teamId: input.teamId,
        pipelineId: updated.id,
        actorId: input.actorId,
        eventType: "METADATA_UPDATE",
        units: 1,
        idempotencyKey: usageKey,
        timestampIso: nowIso,
        metadataJson,
      }),
      metadataJson,
    });
    return updated;
  }

  async deletePipeline(
    input: DeletePipelineInput,
  ): Promise<DeletePipelineResult> {
    this.enforceGuards(input.teamId, 1);
    const result = await this.repository.cascadeDeletePipeline(
      input.teamId,
      input.pipelineId,
      input.expectedVersion,
    );
    if (!result.deleted) {
      if (result.reason === "VERSION_CONFLICT") {
        throw new PitchPublishPipelineError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          "Version conflict while deleting pipeline.",
        );
      }
      throw new PitchPublishPipelineError(
        404,
        "PIPELINE_NOT_FOUND",
        "Pitch publish pipeline not found.",
      );
    }
    const cloudEvent = createCloudEvent({
      type: "com.docusend.pitch_publish.deleted.v1",
      source: CLOUD_EVENT_SOURCE,
      subject: `${input.teamId}/${input.pipelineId}`,
      data: {
        pipelineId: input.pipelineId,
        teamId: input.teamId,
        purgedUsageEvents: result.purgedUsageEvents,
        deletedBy: input.actorId,
      },
    });
    return {
      deleted: true,
      pipelineId: input.pipelineId,
      purgedUsageEvents: result.purgedUsageEvents,
      cloudEvent,
    };
  }
}
