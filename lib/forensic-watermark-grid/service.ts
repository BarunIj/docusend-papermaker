import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum, computeForensicHash } from "./crypto";
import {
  PrismaForensicWatermarkGridRepository,
  type ForensicWatermarkGridRepository,
} from "./repository";
import {
  DEFAULT_GRID_DENSITY,
  DEFAULT_LUMINANCE_ALPHA,
  EVENT_SOURCE_FORENSIC_WATERMARK_GRID,
  EVENT_TYPE_FORENSIC_WATERMARK_GRID,
  ForensicWatermarkGridError,
  MAX_GRID_DENSITY,
  MAX_LUMINANCE_ALPHA,
  MIN_GRID_DENSITY,
  MIN_LUMINANCE_ALPHA,
  type CreateForensicWatermarkGridInput,
  type DeleteForensicWatermarkGridInput,
  type ForensicWatermarkGridRecord,
  type ForensicWatermarkGridResult,
  type ForensicWatermarkPayload,
  type ListForensicWatermarkGridsInput,
  type UpdateForensicWatermarkGridInput,
  type WatermarkGridStatus,
  type WatermarkSteganographyCell,
} from "./types";

/**
 * Computes luminance-adaptive watermark alpha clamped strictly to [0.08, 0.35].
 * Higher ambient/background luminance increases alpha subtly for anti-camera
 * recoverability while staying visually unobtrusive.
 */
export function computeLuminanceAdaptiveAlpha(
  ambientLuminance?: number,
  requestedAlpha?: number,
): number {
  const base =
    requestedAlpha !== undefined
      ? requestedAlpha
      : ambientLuminance !== undefined
        ? MIN_LUMINANCE_ALPHA +
          (MAX_LUMINANCE_ALPHA - MIN_LUMINANCE_ALPHA) *
            Math.max(0, Math.min(1, ambientLuminance))
        : DEFAULT_LUMINANCE_ALPHA;
  const clamped = Math.max(
    MIN_LUMINANCE_ALPHA,
    Math.min(MAX_LUMINANCE_ALPHA, base),
  );
  return Number(clamped.toFixed(4));
}

export function clampGridDensity(gridDensity?: number): number {
  const value = gridDensity ?? DEFAULT_GRID_DENSITY;
  return Math.max(
    MIN_GRID_DENSITY,
    Math.min(MAX_GRID_DENSITY, Math.round(value)),
  );
}

/**
 * Builds deterministic steganographic grid cells embedding slices of the
 * SHA-256 forensic hash across rows x cols with per-cell luminance modulation.
 */
export function buildSteganographyCells(params: {
  forensicHash: string;
  clampedAlpha: number;
  gridDensity: number;
}): WatermarkSteganographyCell[] {
  const { forensicHash, clampedAlpha, gridDensity } = params;
  const cells: WatermarkSteganographyCell[] = [];
  const hashLength = forensicHash.length;
  for (let row = 0; row < gridDensity; row++) {
    for (let col = 0; col < gridDensity; col++) {
      const idx = row * gridDensity + col;
      const offset = (idx * 4) % hashLength;
      const token =
        forensicHash.slice(offset, offset + 4) || forensicHash.slice(0, 4);
      const nibble = Number.parseInt(token[0] ?? "0", 16) || 0;
      const jitter = ((nibble % 5) - 2) * 0.005;
      const cellAlpha = Number(
        Math.max(
          MIN_LUMINANCE_ALPHA,
          Math.min(MAX_LUMINANCE_ALPHA, clampedAlpha + jitter),
        ).toFixed(4),
      );
      cells.push({
        row,
        col,
        bitIndex: idx % 256,
        token,
        alpha: cellAlpha,
      });
    }
  }
  return cells;
}

export interface ForensicWatermarkGridServiceOptions {
  repository?: ForensicWatermarkGridRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class ForensicWatermarkGridService {
  private readonly repository: ForensicWatermarkGridRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: ForensicWatermarkGridServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaForensicWatermarkGridRepository();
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
      throw new ForensicWatermarkGridError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry in ${decision.retryAfterSec}s.`,
        decision.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new ForensicWatermarkGridError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Forensic watermark grid service is temporarily degraded for team ${teamId}.`,
      );
    }
  }

  private emitEvent(
    action: string,
    teamId: string,
    subjectId: string,
    data: Record<string, unknown>,
  ) {
    return createCloudEvent({
      type: EVENT_TYPE_FORENSIC_WATERMARK_GRID,
      source: EVENT_SOURCE_FORENSIC_WATERMARK_GRID,
      subject: `team/${teamId}/grid/${subjectId}`,
      data: {
        action,
        teamId,
        ...data,
      },
    });
  }

  async list(
    input: ListForensicWatermarkGridsInput,
  ): Promise<ForensicWatermarkGridResult<ForensicWatermarkGridRecord[]>> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    try {
      const records = await this.repository.list(input);
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        data: records,
        event: this.emitEvent("LIST", input.teamId, "collection", {
          count: records.length,
          documentId: input.documentId ?? null,
          status: input.status ?? null,
        }),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }
  }

  async create(
    input: CreateForensicWatermarkGridInput,
    createdByUserId: string,
  ): Promise<ForensicWatermarkGridResult<ForensicWatermarkGridRecord>> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository.findByIdempotencyKey(
      input.teamId,
      input.idempotencyKey,
    );
    if (existing) {
      return {
        data: existing,
        replayed: true,
        degraded: existing.status === "DEGRADED",
        event: this.emitEvent("IDEMPOTENT_REPLAY", input.teamId, existing.id, {
          documentId: existing.documentId,
          forensicHash: existing.forensicHash,
          version: existing.version,
        }),
      };
    }

    const utcTimestamp = input.utcTimestamp ?? new Date().toISOString();
    const ambientLuminance = Math.max(
      0,
      Math.min(1, input.ambientLuminance ?? 0.5),
    );
    const clampedAlpha = computeLuminanceAdaptiveAlpha(
      ambientLuminance,
      input.requestedAlpha,
    );
    const gridDensity = clampGridDensity(input.gridDensity);
    const rotationDeg = input.rotationDeg ?? -28;

    const forensicHash = computeForensicHash({
      viewerEmail: input.viewerEmail,
      viewerIp: input.viewerIp,
      utcTimestamp,
    });

    const cells = buildSteganographyCells({
      forensicHash,
      clampedAlpha,
      gridDensity,
    });

    const payloadJson: ForensicWatermarkPayload = {
      viewerEmail: input.viewerEmail.trim().toLowerCase(),
      viewerIp: input.viewerIp.trim(),
      utcTimestamp,
      ambientLuminance,
      clampedAlpha,
      gridDensity,
      rotationDeg,
      hashSegment: forensicHash.slice(0, 16),
      cells,
      degraded: false,
      metadata: input.metadata,
    };

    const status: WatermarkGridStatus = "ACTIVE";
    const version = 1;
    const auditChecksum = computeAuditChecksum({
      teamId: input.teamId,
      documentId: input.documentId,
      forensicHash,
      luminanceAlpha: clampedAlpha,
      gridDensity,
      status,
      version,
      secret: this.signingSecret,
    });

    try {
      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        forensicHash,
        luminanceAlpha: clampedAlpha,
        gridDensity,
        status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId,
      });
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        data: created,
        replayed: false,
        degraded: false,
        event: this.emitEvent("CREATED", input.teamId, created.id, {
          documentId: created.documentId,
          forensicHash: created.forensicHash,
          luminanceAlpha: created.luminanceAlpha,
          gridDensity: created.gridDensity,
          status: created.status,
          version: created.version,
        }),
      };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId);
      throw error;
    }
  }

  async update(
    input: UpdateForensicWatermarkGridInput,
  ): Promise<ForensicWatermarkGridResult<ForensicWatermarkGridRecord>> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    const existing = await this.repository.findById(input.teamId, input.id);
    if (!existing) {
      throw new ForensicWatermarkGridError(
        404,
        "WATERMARK_GRID_NOT_FOUND",
        `Watermark grid ${input.id} not found for team ${input.teamId}.`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new ForensicWatermarkGridError(
        409,
        "VERSION_CONFLICT",
        `Optimistic locking conflict: expected version ${input.expectedVersion}, found ${existing.version}.`,
      );
    }

    const nextStatus = input.status ?? existing.status;
    const nextAmbient =
      input.ambientLuminance !== undefined
        ? Math.max(0, Math.min(1, input.ambientLuminance))
        : existing.payloadJson.ambientLuminance;
    const nextAlpha =
      input.ambientLuminance !== undefined || input.requestedAlpha !== undefined
        ? computeLuminanceAdaptiveAlpha(nextAmbient, input.requestedAlpha)
        : existing.luminanceAlpha;
    const nextDensity =
      input.gridDensity !== undefined
        ? clampGridDensity(input.gridDensity)
        : existing.gridDensity;

    const nextCells =
      nextAlpha !== existing.luminanceAlpha ||
      nextDensity !== existing.gridDensity
        ? buildSteganographyCells({
            forensicHash: existing.forensicHash,
            clampedAlpha: nextAlpha,
            gridDensity: nextDensity,
          })
        : existing.payloadJson.cells;

    const nextPayload: ForensicWatermarkPayload = {
      ...existing.payloadJson,
      ambientLuminance: nextAmbient,
      clampedAlpha: nextAlpha,
      gridDensity: nextDensity,
      cells: nextCells,
      degraded: nextStatus === "DEGRADED",
      metadata:
        input.metadata !== undefined
          ? { ...(existing.payloadJson.metadata ?? {}), ...input.metadata }
          : existing.payloadJson.metadata,
    };

    const nextVersion = existing.version + 1;
    const nextChecksum = computeAuditChecksum({
      teamId: existing.teamId,
      documentId: existing.documentId,
      forensicHash: existing.forensicHash,
      luminanceAlpha: nextAlpha,
      gridDensity: nextDensity,
      status: nextStatus,
      version: nextVersion,
      secret: this.signingSecret,
    });

    try {
      const updated = await this.repository.updateWithVersion({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        luminanceAlpha: nextAlpha,
        gridDensity: nextDensity,
        auditChecksum: nextChecksum,
        payloadJson: nextPayload,
      });
      if (!updated) {
        throw new ForensicWatermarkGridError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict while updating watermark grid ${input.id}.`,
        );
      }
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        data: updated,
        degraded: updated.status === "DEGRADED",
        event: this.emitEvent("UPDATED", input.teamId, updated.id, {
          documentId: updated.documentId,
          status: updated.status,
          version: updated.version,
        }),
      };
    } catch (error) {
      if (!(error instanceof ForensicWatermarkGridError)) {
        this.circuitBreaker.recordFailure(input.teamId);
      }
      throw error;
    }
  }

  async delete(
    input: DeleteForensicWatermarkGridInput,
  ): Promise<ForensicWatermarkGridResult<{ deleted: true; id: string }>> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    try {
      const deleted = await this.repository.delete(input.teamId, input.id);
      if (!deleted) {
        throw new ForensicWatermarkGridError(
          404,
          "WATERMARK_GRID_NOT_FOUND",
          `Watermark grid ${input.id} not found for team ${input.teamId}.`,
        );
      }
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        data: { deleted: true, id: input.id },
        event: this.emitEvent("DELETED", input.teamId, input.id, {
          id: input.id,
        }),
      };
    } catch (error) {
      if (!(error instanceof ForensicWatermarkGridError)) {
        this.circuitBreaker.recordFailure(input.teamId);
      }
      throw error;
    }
  }
}

export const defaultForensicWatermarkGridService =
  new ForensicWatermarkGridService();
