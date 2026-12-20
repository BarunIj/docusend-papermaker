import { randomUUID } from "node:crypto";
import {
  computeCanaryFingerprintHash,
  signCanaryHoneypotChecksum,
} from "./crypto";
import type { CanaryHoneypotTrapRepository } from "./repository";
import type {
  CreateCanaryHoneypotTrapInput,
  PatchCanaryHoneypotTrapInput,
} from "./schema";
import {
  CanaryHoneypotTrapError,
  type CanaryHoneypotCloudEvent,
  type CanaryHoneypotTrapRecord,
  type CanaryMicroVariant,
} from "./types";

const EVENT_TYPE =
  "com.signet.r35.canary_honeypot_document_leak_trap.v1" as const;
const EVENT_SOURCE = "/api/v2/docusend_papermaker/canary-honeypot-trap";
const BREAKER_FAILURE_THRESHOLD = 5;
const BREAKER_WINDOW_MS = 30_000;
const RATE_LIMIT_CAPACITY = 60;
const RATE_LIMIT_REFILL_PER_MS = 60 / 60_000;

const NON_MATERIAL_PHRASE_BANK: readonly (readonly string[])[] = [
  ["additionally", "furthermore", "moreover", "in addition"],
  ["primarily", "principally", "chiefly", "largely"],
  ["subsequently", "thereafter", "following this", "afterward"],
  ["accordingly", "consequently", "as a result", "therefore"],
];

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export function buildNonMaterialMicroVariants(
  fingerprintHash: string,
  slots: number,
): CanaryMicroVariant[] {
  const variants: CanaryMicroVariant[] = [];
  for (let i = 0; i < slots; i += 1) {
    const bank = NON_MATERIAL_PHRASE_BANK[i % NON_MATERIAL_PHRASE_BANK.length];
    const byteVal = Number.parseInt(
      fingerprintHash.slice((i * 2) % 62, ((i * 2) % 62) + 2),
      16,
    );
    const phrase = bank[byteVal % bank.length];
    variants.push({ slotIndex: i, phrase, nonMaterial: true });
  }
  return variants;
}

export function attributeLeakedDocument(
  traps: CanaryHoneypotTrapRecord[],
  observedFingerprintHash: string,
): { matched: boolean; buyerId: string | null; trapId: string | null } {
  const found = traps.find(
    (t) => t.fingerprintHash === observedFingerprintHash,
  );
  if (!found) {
    return { matched: false, buyerId: null, trapId: null };
  }
  return { matched: true, buyerId: found.buyerId, trapId: found.id };
}

export class CanaryHoneypotTrapService {
  private readonly repo: CanaryHoneypotTrapRepository;
  private readonly secretOverride?: string;
  private readonly failureWindows = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();
  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly rateLimitCapacity: number;

  constructor(
    repo: CanaryHoneypotTrapRepository,
    options?: { secretOverride?: string; rateLimitCapacity?: number },
  ) {
    this.repo = repo;
    this.secretOverride = options?.secretOverride;
    this.rateLimitCapacity = options?.rateLimitCapacity ?? RATE_LIMIT_CAPACITY;
  }

  private now(): number {
    return Date.now();
  }

  private enforceRateLimit(teamId: string): void {
    const now = this.now();
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: now,
    };
    const elapsed = Math.max(0, now - existing.lastRefillMs);
    const refilled = Math.min(
      this.rateLimitCapacity,
      existing.tokens + elapsed * RATE_LIMIT_REFILL_PER_MS,
    );
    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: now });
      throw new CanaryHoneypotTrapError(
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}`,
        429,
      );
    }
    this.buckets.set(teamId, { tokens: refilled - 1, lastRefillMs: now });
  }

  private assertCircuitClosed(teamId: string): void {
    const now = this.now();
    const recent = (this.failureWindows.get(teamId) ?? []).filter(
      (ts) => now - ts <= BREAKER_WINDOW_MS,
    );
    this.failureWindows.set(teamId, recent);
    if (recent.length >= BREAKER_FAILURE_THRESHOLD) {
      this.degradedTenants.add(teamId);
      throw new CanaryHoneypotTrapError(
        "CIRCUIT_OPEN",
        `Circuit breaker open for team ${teamId}`,
        503,
      );
    }
    this.degradedTenants.delete(teamId);
  }

  private recordFailure(teamId: string): void {
    const now = this.now();
    const recent = (this.failureWindows.get(teamId) ?? []).filter(
      (ts) => now - ts <= BREAKER_WINDOW_MS,
    );
    recent.push(now);
    this.failureWindows.set(teamId, recent);
    if (recent.length >= BREAKER_FAILURE_THRESHOLD) {
      this.degradedTenants.add(teamId);
    }
  }

  isDegraded(teamId: string): boolean {
    return this.degradedTenants.has(teamId);
  }

  buildCloudEvent(
    record: CanaryHoneypotTrapRecord,
    action: string,
  ): CanaryHoneypotCloudEvent<Record<string, unknown>> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: EVENT_SOURCE,
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: `teams/${record.teamId}/canary-honeypot-trap/${record.id}`,
      data: {
        action,
        id: record.id,
        teamId: record.teamId,
        documentId: record.documentId,
        buyerId: record.buyerId,
        fingerprintHash: record.fingerprintHash,
        status: record.status,
        version: record.version,
        auditChecksum: record.auditChecksum,
      },
    };
  }

  async listTraps(params: {
    teamId: string;
    documentId?: string;
    limit: number;
  }): Promise<{ items: CanaryHoneypotTrapRecord[]; degraded: boolean }> {
    this.enforceRateLimit(params.teamId);
    this.assertCircuitClosed(params.teamId);
    try {
      const items = await this.repo.list(params);
      return { items, degraded: this.isDegraded(params.teamId) };
    } catch (err) {
      this.recordFailure(params.teamId);
      throw err;
    }
  }

  async createTrap(
    input: CreateCanaryHoneypotTrapInput,
    actorUserId: string,
  ): Promise<{
    record: CanaryHoneypotTrapRecord;
    idempotentReplay: boolean;
    event: CanaryHoneypotCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    try {
      const existing = await this.repo.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          idempotentReplay: true,
          event: this.buildCloudEvent(existing, "canary_honeypot.replayed"),
        };
      }

      const fingerprintHash = computeCanaryFingerprintHash({
        teamId: input.teamId,
        documentId: input.documentId,
        buyerId: input.buyerId,
      });
      const microVariants = buildNonMaterialMicroVariants(
        fingerprintHash,
        input.variantSlots,
      );
      const status = "ARMED";
      const payloadJson: Record<string, unknown> = {
        documentId: input.documentId,
        buyerId: input.buyerId,
        fingerprintHash,
        nonMaterialOnly: true,
        metadata: input.metadata ?? {},
      };
      const auditChecksum = signCanaryHoneypotChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          fingerprintHash,
          status,
          payloadJson,
        },
        this.secretOverride,
      );

      const record = await this.repo.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        documentId: input.documentId,
        buyerId: input.buyerId,
        fingerprintHash,
        microVariantJson: microVariants,
        status,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record,
        idempotentReplay: false,
        event: this.buildCloudEvent(record, "canary_honeypot.created"),
      };
    } catch (err) {
      this.recordFailure(input.teamId);
      throw err;
    }
  }

  async updateTrap(input: PatchCanaryHoneypotTrapInput): Promise<{
    record: CanaryHoneypotTrapRecord;
    event: CanaryHoneypotCloudEvent<Record<string, unknown>>;
  }> {
    this.enforceRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);
    const current = await this.repo.findById(input.teamId, input.id);
    if (!current) {
      throw new CanaryHoneypotTrapError(
        "NOT_FOUND",
        "Canary honeypot trap not found",
        404,
      );
    }
    if (current.version !== input.expectedVersion) {
      throw new CanaryHoneypotTrapError(
        "VERSION_CONFLICT",
        `Expected version ${input.expectedVersion}, found ${current.version}`,
        409,
      );
    }

    const basePayload =
      current.payloadJson && typeof current.payloadJson === "object"
        ? (current.payloadJson as Record<string, unknown>)
        : {};
    const payloadJson: Record<string, unknown> = {
      ...basePayload,
      ...(input.leakSourceNote ? { leakSourceNote: input.leakSourceNote } : {}),
    };
    const auditChecksum = signCanaryHoneypotChecksum(
      {
        teamId: input.teamId,
        id: input.id,
        status: input.status,
        version: input.expectedVersion + 1,
        payloadJson,
      },
      this.secretOverride,
    );

    const updated = await this.repo.updateOptimistic({
      teamId: input.teamId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: input.status,
      auditChecksum,
      payloadJson,
    });
    if (!updated) {
      throw new CanaryHoneypotTrapError(
        "VERSION_CONFLICT",
        "Concurrent update detected",
        409,
      );
    }

    return {
      record: updated,
      event: this.buildCloudEvent(updated, "canary_honeypot.updated"),
    };
  }

  async deleteTrap(teamId: string, id: string): Promise<{ deleted: boolean }> {
    this.enforceRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    const deleted = await this.repo.deleteById(teamId, id);
    if (!deleted) {
      throw new CanaryHoneypotTrapError(
        "NOT_FOUND",
        "Canary honeypot trap not found",
        404,
      );
    }
    return { deleted: true };
  }
}
