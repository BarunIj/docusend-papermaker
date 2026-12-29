import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import {
  computePreviewAuditChecksum,
  verifyPreviewAuditChecksum,
} from "./crypto";
import {
  PrismaSandboxedAssetPreviewRepository,
  type PreviewListFilters,
  type SandboxedAssetPreviewRepository,
} from "./repository";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  INLINE_SIZE_THRESHOLD_BYTES,
  LOAD_SLA_MS,
  MAX_ASSET_SIZE_BYTES,
  MAX_ESTIMATED_LOAD_MS,
  PreviewServiceError,
  type AssetKind,
  type CreatePreviewInput,
  type DeletePreviewInput,
  type PreviewLoadPlan,
  type PreviewStatus,
  type SandboxedAssetPreviewRecord,
  type TileStrategy,
  type UpdatePreviewStatusInput,
} from "./types";

const DEFAULT_TILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB per server tile
const BASE_INLINE_LATENCY_MS = 180;
const BASE_TILED_FIRST_FRAME_MS = 320;

const KIND_COMPLEXITY: Record<
  AssetKind,
  { inlineFactor: number; tileStrategy: TileStrategy }
> = {
  CAD_STEP: { inlineFactor: 1.35, tileStrategy: "CAD_BREP_TILE" },
  MESH_3D: { inlineFactor: 1.15, tileStrategy: "MESH_TILE" },
  CODE_REPO: { inlineFactor: 1.0, tileStrategy: "AST_TILE" },
};

/**
 * Zero-clone server-tiled AST/mesh preview planner.
 * Enforces readOnlyWatermark=true and guarantees estimatedLoadMs < 3000ms for
 * assets up to 50 MB by automatically transitioning oversized assets to TILED mode.
 */
export function planSandboxedPreview(
  assetKind: AssetKind,
  sizeBytes: number,
): PreviewLoadPlan {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
    throw new PreviewServiceError(
      400,
      "INVALID_SIZE_BYTES",
      "sizeBytes must be a non-negative integer.",
    );
  }
  if (sizeBytes > MAX_ASSET_SIZE_BYTES) {
    throw new PreviewServiceError(
      400,
      "ASSET_TOO_LARGE",
      `Asset size ${sizeBytes} exceeds maximum supported preview size of ${MAX_ASSET_SIZE_BYTES} bytes (50 MB).`,
    );
  }

  const sizeMb = sizeBytes / (1024 * 1024);
  const { inlineFactor, tileStrategy } = KIND_COMPLEXITY[assetKind];
  const rawInlineMs = Math.round(
    BASE_INLINE_LATENCY_MS + sizeMb * 400 * inlineFactor,
  );

  const shouldTile =
    sizeBytes > INLINE_SIZE_THRESHOLD_BYTES || rawInlineMs >= 2_200;

  if (!shouldTile) {
    return {
      assetKind,
      sizeBytes,
      estimatedLoadMs: Math.min(rawInlineMs, MAX_ESTIMATED_LOAD_MS),
      readOnlyWatermark: true,
      zeroClone: true,
      tiled: false,
      tileCount: 1,
      tileSizeBytes: Math.max(sizeBytes, 1),
      strategy: "INLINE",
      initialStatus: "READY",
    };
  }

  const tileCount = Math.max(2, Math.ceil(sizeBytes / DEFAULT_TILE_SIZE_BYTES));
  const tiledLoadMs = Math.min(
    MAX_ESTIMATED_LOAD_MS,
    Math.round(
      BASE_TILED_FIRST_FRAME_MS +
        Math.log2(tileCount + 1) * 210 * inlineFactor +
        sizeMb * 12,
    ),
  );

  return {
    assetKind,
    sizeBytes,
    estimatedLoadMs: tiledLoadMs,
    readOnlyWatermark: true,
    zeroClone: true,
    tiled: true,
    tileCount,
    tileSizeBytes: DEFAULT_TILE_SIZE_BYTES,
    strategy: tileStrategy,
    initialStatus: "TILED",
  };
}

export interface PreviewEventData {
  featureId: typeof FEATURE_ID;
  action:
    | "preview.created"
    | "preview.replayed"
    | "preview.status_updated"
    | "preview.deleted";
  teamId: string;
  previewId: string;
  assetId: string;
  assetKind: AssetKind;
  status: PreviewStatus;
  version: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  auditChecksum: string;
}

export interface PreviewServiceOptions {
  repository?: SandboxedAssetPreviewRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  onEvent?: (event: CloudEventEnvelope<PreviewEventData>) => void;
  now?: () => number;
}

export interface CreatePreviewResult {
  record: SandboxedAssetPreviewRecord;
  plan: PreviewLoadPlan;
  idempotentReplay: boolean;
  event: CloudEventEnvelope<PreviewEventData>;
}

export interface UpdatePreviewResult {
  record: SandboxedAssetPreviewRecord;
  event: CloudEventEnvelope<PreviewEventData>;
}

export interface DeletePreviewResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<PreviewEventData>;
}

export class SandboxedAssetPreviewService {
  private readonly repository: SandboxedAssetPreviewRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly onEvent?: (
    event: CloudEventEnvelope<PreviewEventData>,
  ) => void;
  private readonly now: () => number;

  constructor(options: PreviewServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaSandboxedAssetPreviewRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.onEvent = options.onEvent;
    this.now = options.now ?? (() => Date.now());
  }

  private enforceResilienceGuards(teamId: string): void {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new PreviewServiceError(
        503,
        "CIRCUIT_OPEN",
        "Sandboxed previewer is temporarily degraded for this team; please retry shortly.",
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new PreviewServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many preview requests for this team.",
        { retryAfterSec: rate.retryAfterSec },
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
      if (
        error instanceof PreviewServiceError &&
        error.httpStatus >= 400 &&
        error.httpStatus < 500
      ) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  private emitEvent(
    action: PreviewEventData["action"],
    record: SandboxedAssetPreviewRecord,
  ): CloudEventEnvelope<PreviewEventData> {
    const event = createCloudEvent<PreviewEventData>({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `teams/${record.teamId}/previews/${record.id}`,
      data: {
        featureId: FEATURE_ID,
        action,
        teamId: record.teamId,
        previewId: record.id,
        assetId: record.assetId,
        assetKind: record.assetKind,
        status: record.status,
        version: record.version,
        estimatedLoadMs: record.estimatedLoadMs,
        readOnlyWatermark: record.readOnlyWatermark,
        auditChecksum: record.auditChecksum,
      },
    });
    this.onEvent?.(event);
    return event;
  }

  async listPreviews(
    teamId: string,
    filters?: PreviewListFilters,
  ): Promise<SandboxedAssetPreviewRecord[]> {
    this.enforceResilienceGuards(teamId);
    return this.runWithCircuitBreaker(teamId, () =>
      this.repository.listByTeam(teamId, filters),
    );
  }

  async getPreviewById(
    teamId: string,
    id: string,
  ): Promise<SandboxedAssetPreviewRecord> {
    this.enforceResilienceGuards(teamId);
    const record = await this.runWithCircuitBreaker(teamId, () =>
      this.repository.findByIdForTeam(teamId, id),
    );
    if (!record) {
      throw new PreviewServiceError(
        404,
        "PREVIEW_NOT_FOUND",
        "Sandboxed asset preview not found for this team.",
      );
    }
    return record;
  }

  async createPreview(input: CreatePreviewInput): Promise<CreatePreviewResult> {
    if (input.readOnlyWatermark === false) {
      throw new PreviewServiceError(
        400,
        "WATERMARK_REQUIRED",
        "readOnlyWatermark must remain true for sandboxed previews.",
      );
    }

    this.enforceResilienceGuards(input.teamId);
    const plan = planSandboxedPreview(input.assetKind, input.sizeBytes);

    // Defensive SLA invariant check
    if (plan.estimatedLoadMs >= LOAD_SLA_MS) {
      throw new PreviewServiceError(
        503,
        "LOAD_SLA_EXCEEDED",
        `Planned preview load (${plan.estimatedLoadMs}ms) exceeds ${LOAD_SLA_MS}ms SLA.`,
      );
    }

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByTeamAndIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const event = this.emitEvent("preview.replayed", existing);
        return {
          record: existing,
          plan,
          idempotentReplay: true,
          event,
        };
      }

      const initialVersion = 1;
      const auditChecksum = computePreviewAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          assetId: input.assetId,
          assetKind: input.assetKind,
          sizeBytes: input.sizeBytes,
          estimatedLoadMs: plan.estimatedLoadMs,
          readOnlyWatermark: true,
          status: plan.initialStatus,
          version: initialVersion,
        },
        this.signingSecret,
      );

      const payloadJson: Record<string, unknown> = {
        ...(input.payloadJson ?? {}),
        planner: {
          featureId: FEATURE_ID,
          zeroClone: plan.zeroClone,
          tiled: plan.tiled,
          tileCount: plan.tileCount,
          tileSizeBytes: plan.tileSizeBytes,
          strategy: plan.strategy,
          loadSlaMs: LOAD_SLA_MS,
        },
      };

      const record = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        assetId: input.assetId,
        assetKind: input.assetKind,
        sizeBytes: input.sizeBytes,
        estimatedLoadMs: plan.estimatedLoadMs,
        readOnlyWatermark: true,
        status: plan.initialStatus,
        version: initialVersion,
        auditChecksum,
        payloadJson,
        createdByUserId: input.createdByUserId,
      });

      const event = this.emitEvent("preview.created", record);
      return {
        record,
        plan,
        idempotentReplay: false,
        event,
      };
    });
  }

  async updateStatus(
    input: UpdatePreviewStatusInput,
  ): Promise<UpdatePreviewResult> {
    this.enforceResilienceGuards(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdForTeam(
        input.teamId,
        input.id,
      );
      if (!existing) {
        throw new PreviewServiceError(
          404,
          "PREVIEW_NOT_FOUND",
          "Sandboxed asset preview not found for this team.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new PreviewServiceError(
          409,
          "VERSION_CONFLICT",
          `Version conflict: expected ${input.expectedVersion}, current is ${existing.version}.`,
        );
      }

      const nextVersion = existing.version + 1;
      const auditChecksum = computePreviewAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          assetId: existing.assetId,
          assetKind: existing.assetKind,
          sizeBytes: existing.sizeBytes,
          estimatedLoadMs: existing.estimatedLoadMs,
          readOnlyWatermark: true,
          status: input.status,
          version: nextVersion,
        },
        this.signingSecret,
      );

      const mergedPayload: Record<string, unknown> = {
        ...existing.payloadJson,
        ...(input.payloadJson ?? {}),
      };

      const updated = await this.repository.updateIfVersionMatches(
        input.teamId,
        input.id,
        input.expectedVersion,
        {
          status: input.status,
          version: nextVersion,
          auditChecksum,
          payloadJson: mergedPayload,
        },
      );

      if (!updated) {
        throw new PreviewServiceError(
          409,
          "VERSION_CONFLICT",
          "Preview was concurrently modified; please reload and retry.",
        );
      }

      const event = this.emitEvent("preview.status_updated", updated);
      return { record: updated, event };
    });
  }

  async deletePreview(input: DeletePreviewInput): Promise<DeletePreviewResult> {
    this.enforceResilienceGuards(input.teamId);

    return this.runWithCircuitBreaker(input.teamId, async () => {
      const existing = await this.repository.findByIdForTeam(
        input.teamId,
        input.id,
      );
      if (!existing) {
        throw new PreviewServiceError(
          404,
          "PREVIEW_NOT_FOUND",
          "Sandboxed asset preview not found for this team.",
        );
      }

      const deleted = await this.repository.deleteForTeam(
        input.teamId,
        input.id,
      );
      if (!deleted) {
        throw new PreviewServiceError(
          404,
          "PREVIEW_NOT_FOUND",
          "Sandboxed asset preview not found for this team.",
        );
      }

      const event = this.emitEvent("preview.deleted", existing);
      return {
        deleted: true,
        id: existing.id,
        teamId: existing.teamId,
        event,
      };
    });
  }

  verifyRecordChecksum(record: SandboxedAssetPreviewRecord): boolean {
    return verifyPreviewAuditChecksum(
      {
        teamId: record.teamId,
        idempotencyKey: record.idempotencyKey,
        assetId: record.assetId,
        assetKind: record.assetKind,
        sizeBytes: record.sizeBytes,
        estimatedLoadMs: record.estimatedLoadMs,
        readOnlyWatermark: record.readOnlyWatermark,
        status: record.status,
        version: record.version,
      },
      record.auditChecksum,
      this.signingSecret,
    );
  }
}
