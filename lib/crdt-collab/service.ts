import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { computeCrdtAuditChecksum } from "./crypto";
import {
  PrismaCrdtCollabRepository,
  type CrdtCollabRepository,
} from "./repository";
import {
  CRDT_COLLAB_EVENT_SOURCE,
  CRDT_COLLAB_EVENT_TYPE,
  CrdtCollabError,
  FEATURE_ID,
  type CrdtCreateResult,
  type CrdtDeleteResult,
  type CrdtListResult,
  type CrdtMergeResult,
  type CrdtSnapshotStatus,
  type CrdtStateVectorMergeResult,
  type CreateCrdtSnapshotInput,
  type ListCrdtSnapshotsQuery,
  type MergeCrdtSnapshotInput,
} from "./types";

const HEX_PATTERN = /^[0-9a-fA-F]{2,4096}$/;

function validateHexVector(hex: string, fieldName: string): Buffer {
  const trimmed = hex.trim();
  if (!HEX_PATTERN.test(trimmed) || trimmed.length % 2 !== 0) {
    throw new CrdtCollabError(
      400,
      "VALIDATION_ERROR",
      `${fieldName} must be an even-length hexadecimal string.`,
    );
  }
  return Buffer.from(trimmed, "hex");
}

function extractClockMap(
  payload?: Record<string, unknown>,
): Record<string, number> {
  if (!payload) return {};
  const raw = payload.clockMap;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const clock: Record<string, number> = {};
  for (const [peer, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      clock[peer] = Math.floor(value);
    }
  }
  return clock;
}

/**
 * Deterministic CRDT state-vector join (bytewise lattice maximum + peer clock merge).
 * Commutative, associative, and idempotent: merge(A, B) === merge(B, A), merge(A, A) === A.
 */
export function mergeStateVectors(
  baseHex: string,
  incomingHex: string,
  baseClock: Record<string, number> = {},
  incomingClock: Record<string, number> = {},
): CrdtStateVectorMergeResult {
  const baseBuf = validateHexVector(baseHex, "baseStateVectorHex");
  const incomingBuf = validateHexVector(incomingHex, "incomingStateVectorHex");
  const maxLen = Math.max(baseBuf.length, incomingBuf.length);
  const mergedBuf = Buffer.alloc(maxLen);

  let baseAhead = false;
  let incomingAhead = false;

  for (let i = 0; i < maxLen; i += 1) {
    const b = i < baseBuf.length ? baseBuf[i] : 0;
    const inc = i < incomingBuf.length ? incomingBuf[i] : 0;
    if (b > inc) baseAhead = true;
    if (inc > b) incomingAhead = true;
    mergedBuf[i] = b >= inc ? b : inc;
  }

  const mergedClock: Record<string, number> = {};
  const peers = new Set<string>([
    ...Object.keys(baseClock),
    ...Object.keys(incomingClock),
  ]);
  for (const peer of Array.from(peers).sort()) {
    const bVal = baseClock[peer] ?? 0;
    const iVal = incomingClock[peer] ?? 0;
    if (bVal > iVal) baseAhead = true;
    if (iVal > bVal) incomingAhead = true;
    mergedClock[peer] = Math.max(bVal, iVal);
  }

  return {
    mergedStateVectorHex: mergedBuf.toString("hex"),
    mergedClock,
    hadDivergence: baseAhead && incomingAhead,
    byteLength: maxLen,
  };
}

export interface CrdtCollabServiceOptions {
  repository?: CrdtCollabRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
  onEvent?: (event: CloudEventEnvelope<Record<string, unknown>>) => void;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "P2002";
}

export class CrdtCollabService {
  private readonly repository: CrdtCollabRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;
  private readonly onEvent?: (
    event: CloudEventEnvelope<Record<string, unknown>>,
  ) => void;

  constructor(options: CrdtCollabServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaCrdtCollabRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
    this.onEvent = options.onEvent;
  }

  private assertTeamId(teamId: string): string {
    const trimmed = teamId.trim();
    if (!trimmed) {
      throw new CrdtCollabError(
        400,
        "VALIDATION_ERROR",
        "A valid teamId is required.",
      );
    }
    return trimmed;
  }

  private enforceRateLimit(teamId: string): void {
    const result = this.rateLimiter.consume(teamId, 1, this.now());
    if (!result.allowed) {
      throw new CrdtCollabError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Rate limit exceeded for CRDT collaboration operations.",
        { retryAfterSec: result.retryAfterSec },
      );
    }
  }

  private emitEvent(
    subject: string,
    data: Record<string, unknown>,
  ): CloudEventEnvelope<Record<string, unknown>> {
    const event = createCloudEvent<Record<string, unknown>>({
      type: CRDT_COLLAB_EVENT_TYPE,
      source: CRDT_COLLAB_EVENT_SOURCE,
      subject,
      data: {
        featureId: FEATURE_ID,
        ...data,
      },
    });
    if (this.onEvent) {
      this.onEvent(event);
    }
    return event;
  }

  async listSnapshots(query: ListCrdtSnapshotsQuery): Promise<CrdtListResult> {
    const teamId = this.assertTeamId(query.teamId);
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      const event = this.emitEvent(`${teamId}/snapshots`, {
        action: "list_degraded",
        teamId,
        degraded: true,
        reason: "CIRCUIT_OPEN",
      });
      return {
        items: [],
        total: 0,
        degraded: true,
        event,
      };
    }

    try {
      const result = await this.repository.list({ ...query, teamId });
      this.circuitBreaker.recordSuccess(teamId);
      const event = this.emitEvent(`${teamId}/snapshots`, {
        action: "list",
        teamId,
        count: result.items.length,
        total: result.total,
      });
      return {
        items: result.items,
        total: result.total,
        degraded: false,
        event,
      };
    } catch (err) {
      if (err instanceof CrdtCollabError) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new CrdtCollabError(
        503,
        "INTERNAL_ERROR",
        "Failed to list CRDT snapshots.",
      );
    }
  }

  async createSnapshot(
    input: CreateCrdtSnapshotInput,
  ): Promise<CrdtCreateResult> {
    const teamId = this.assertTeamId(input.teamId);
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new CrdtCollabError(
        503,
        "CIRCUIT_OPEN",
        "CRDT collaboration circuit breaker is open for this team.",
      );
    }

    const normalizedHex = validateHexVector(
      input.stateVectorHex,
      "stateVectorHex",
    ).toString("hex");
    const activeEditors = input.activeEditors ?? 1;
    const propagationMs = input.propagationMs ?? 12;
    const status: CrdtSnapshotStatus = input.status ?? "SYNCED";
    const payloadJson = input.payloadJson ?? {};

    try {
      const existing = await this.repository.findByIdempotencyKey(
        teamId,
        input.idempotencyKey,
      );
      if (existing) {
        if (
          existing.documentId !== input.documentId ||
          existing.roomId !== input.roomId
        ) {
          throw new CrdtCollabError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "Idempotency key already used for a different document or room.",
          );
        }
        this.circuitBreaker.recordSuccess(teamId);
        const event = this.emitEvent(`${teamId}/${existing.documentId}`, {
          action: "snapshot_replayed",
          teamId,
          snapshotId: existing.id,
          documentId: existing.documentId,
          roomId: existing.roomId,
          version: existing.version,
          idempotentReplay: true,
        });
        return {
          data: existing,
          idempotentReplay: true,
          event,
        };
      }

      const auditChecksum = computeCrdtAuditChecksum(
        {
          teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          roomId: input.roomId,
          stateVectorHex: normalizedHex,
          activeEditors,
          propagationMs,
          status,
          version: 1,
          payloadJson,
        },
        this.signingSecret,
      );

      let created;
      try {
        created = await this.repository.create({
          teamId,
          idempotencyKey: input.idempotencyKey,
          documentId: input.documentId,
          roomId: input.roomId,
          stateVectorHex: normalizedHex,
          activeEditors,
          propagationMs,
          status,
          version: 1,
          auditChecksum,
          payloadJson,
          createdByUserId: input.createdByUserId,
        });
      } catch (createErr) {
        if (isUniqueConstraintError(createErr)) {
          const raced = await this.repository.findByIdempotencyKey(
            teamId,
            input.idempotencyKey,
          );
          if (
            raced &&
            raced.documentId === input.documentId &&
            raced.roomId === input.roomId
          ) {
            this.circuitBreaker.recordSuccess(teamId);
            const replayEvent = this.emitEvent(
              `${teamId}/${raced.documentId}`,
              {
                action: "snapshot_replayed",
                teamId,
                snapshotId: raced.id,
                documentId: raced.documentId,
                roomId: raced.roomId,
                version: raced.version,
                idempotentReplay: true,
              },
            );
            return {
              data: raced,
              idempotentReplay: true,
              event: replayEvent,
            };
          }
          throw new CrdtCollabError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "Idempotency key conflict while creating snapshot.",
          );
        }
        throw createErr;
      }

      this.circuitBreaker.recordSuccess(teamId);
      const event = this.emitEvent(`${teamId}/${created.documentId}`, {
        action: "snapshot_created",
        teamId,
        snapshotId: created.id,
        documentId: created.documentId,
        roomId: created.roomId,
        version: created.version,
        activeEditors: created.activeEditors,
        propagationMs: created.propagationMs,
        status: created.status,
      });

      return {
        data: created,
        idempotentReplay: false,
        event,
      };
    } catch (err) {
      if (err instanceof CrdtCollabError) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new CrdtCollabError(
        503,
        "INTERNAL_ERROR",
        "Failed to create CRDT snapshot.",
      );
    }
  }

  async mergeSnapshot(input: MergeCrdtSnapshotInput): Promise<CrdtMergeResult> {
    const teamId = this.assertTeamId(input.teamId);
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new CrdtCollabError(
        503,
        "CIRCUIT_OPEN",
        "CRDT collaboration circuit breaker is open for this team.",
      );
    }

    try {
      const existing = await this.repository.findById(teamId, input.id);
      if (!existing) {
        throw new CrdtCollabError(
          404,
          "NOT_FOUND",
          "CRDT snapshot not found for this team.",
        );
      }

      if (existing.teamId !== teamId) {
        throw new CrdtCollabError(
          403,
          "TENANT_ISOLATION_VIOLATION",
          "Cross-tenant CRDT snapshot access is forbidden.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new CrdtCollabError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
          {
            expectedVersion: input.expectedVersion,
            actualVersion: existing.version,
          },
        );
      }

      let nextStateVectorHex = existing.stateVectorHex;
      let mergeResult: CrdtStateVectorMergeResult | undefined;
      let nextPayloadJson: Record<string, unknown> = {
        ...existing.payloadJson,
        ...(input.payloadJson ?? {}),
      };

      if (input.incomingStateVectorHex !== undefined) {
        mergeResult = mergeStateVectors(
          existing.stateVectorHex,
          input.incomingStateVectorHex,
          extractClockMap(existing.payloadJson),
          extractClockMap(input.payloadJson),
        );
        nextStateVectorHex = mergeResult.mergedStateVectorHex;
        if (Object.keys(mergeResult.mergedClock).length > 0) {
          nextPayloadJson = {
            ...nextPayloadJson,
            clockMap: mergeResult.mergedClock,
          };
        }
        nextPayloadJson = {
          ...nextPayloadJson,
          lastMergedByUserId: input.updatedByUserId,
          hadDivergence: mergeResult.hadDivergence,
        };
      }

      const nextActiveEditors = input.activeEditors ?? existing.activeEditors;
      const nextPropagationMs = input.propagationMs ?? existing.propagationMs;
      const nextStatus: CrdtSnapshotStatus =
        input.status ?? (mergeResult?.hadDivergence ? "MERGING" : "SYNCED");
      const nextVersion = existing.version + 1;

      const auditChecksum = computeCrdtAuditChecksum(
        {
          teamId,
          idempotencyKey: existing.idempotencyKey,
          documentId: existing.documentId,
          roomId: existing.roomId,
          stateVectorHex: nextStateVectorHex,
          activeEditors: nextActiveEditors,
          propagationMs: nextPropagationMs,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayloadJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock({
        id: existing.id,
        teamId,
        expectedVersion: input.expectedVersion,
        data: {
          stateVectorHex: nextStateVectorHex,
          activeEditors: nextActiveEditors,
          propagationMs: nextPropagationMs,
          status: nextStatus,
          auditChecksum,
          payloadJson: nextPayloadJson,
        },
      });

      if (!updated) {
        throw new CrdtCollabError(
          409,
          "VERSION_CONFLICT",
          "Optimistic lock conflict: snapshot was updated concurrently.",
        );
      }

      this.circuitBreaker.recordSuccess(teamId);
      const event = this.emitEvent(`${teamId}/${updated.documentId}`, {
        action: "snapshot_merged",
        teamId,
        snapshotId: updated.id,
        documentId: updated.documentId,
        roomId: updated.roomId,
        version: updated.version,
        activeEditors: updated.activeEditors,
        propagationMs: updated.propagationMs,
        status: updated.status,
        hadDivergence: mergeResult?.hadDivergence ?? false,
      });

      return {
        data: updated,
        merge: mergeResult,
        event,
      };
    } catch (err) {
      if (err instanceof CrdtCollabError) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new CrdtCollabError(
        503,
        "INTERNAL_ERROR",
        "Failed to merge CRDT snapshot.",
      );
    }
  }

  async deleteSnapshot(
    teamIdRaw: string,
    id: string,
    deletedByUserId: string,
  ): Promise<CrdtDeleteResult> {
    const teamId = this.assertTeamId(teamIdRaw);
    this.enforceRateLimit(teamId);

    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new CrdtCollabError(
        503,
        "CIRCUIT_OPEN",
        "CRDT collaboration circuit breaker is open for this team.",
      );
    }

    try {
      const deleted = await this.repository.deleteById(teamId, id);
      if (!deleted) {
        throw new CrdtCollabError(
          404,
          "NOT_FOUND",
          "CRDT snapshot not found for this team.",
        );
      }

      this.circuitBreaker.recordSuccess(teamId);
      const event = this.emitEvent(`${teamId}/${id}`, {
        action: "snapshot_deleted",
        teamId,
        snapshotId: id,
        deletedByUserId,
      });

      return {
        deleted: true,
        id,
        teamId,
        event,
      };
    } catch (err) {
      if (err instanceof CrdtCollabError) {
        throw err;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw new CrdtCollabError(
        503,
        "INTERNAL_ERROR",
        "Failed to delete CRDT snapshot.",
      );
    }
  }
}
