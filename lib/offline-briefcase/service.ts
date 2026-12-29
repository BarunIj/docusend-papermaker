import { randomUUID } from "node:crypto";
import {
  decryptBriefcasePayload,
  encryptBriefcasePayload,
  sha256Hex,
  signServerLeaseToken,
  verifyServerLeaseToken,
} from "./crypto";
import {
  PrismaOfflineBriefcaseRepository,
  type OfflineBriefcaseRepository,
} from "./repository";
import {
  OFFLINE_BRIEFCASE_FEATURE_ID,
  OfflineBriefcaseError,
  type BriefcaseStatus,
  type CreateBriefcaseInput,
  type OfflineBriefcaseRecord,
  type PatchBriefcaseInput,
} from "./types";

interface TokenBucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface OfflineBriefcaseServiceOptions {
  repository?: OfflineBriefcaseRepository;
  explicitSecret?: string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSec?: number;
  circuitFailureThreshold?: number;
  circuitWindowMs?: number;
  now?: () => number;
}

export class OfflineBriefcaseService {
  private readonly repository: OfflineBriefcaseRepository;
  private readonly explicitSecret?: string;
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSec: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitWindowMs: number;
  private readonly now: () => number;

  private readonly buckets = new Map<string, TokenBucketState>();
  private readonly failureTimestamps = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: OfflineBriefcaseServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaOfflineBriefcaseRepository();
    this.explicitSecret = options.explicitSecret;
    this.rateLimitCapacity = options.rateLimitCapacity ?? 30;
    this.rateLimitRefillPerSec = options.rateLimitRefillPerSec ?? 1;
    this.circuitFailureThreshold = options.circuitFailureThreshold ?? 5;
    this.circuitWindowMs = options.circuitWindowMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  isDegraded(teamId: string): boolean {
    const cutoff = this.now() - this.circuitWindowMs;
    const recent = (this.failureTimestamps.get(teamId) ?? []).filter(
      (t) => t >= cutoff,
    );
    this.failureTimestamps.set(teamId, recent);
    if (recent.length >= this.circuitFailureThreshold) {
      this.degradedTenants.add(teamId);
      return true;
    }
    this.degradedTenants.delete(teamId);
    return false;
  }

  recordFailure(teamId: string): void {
    const nowMs = this.now();
    const cutoff = nowMs - this.circuitWindowMs;
    const recent = (this.failureTimestamps.get(teamId) ?? []).filter(
      (t) => t >= cutoff,
    );
    recent.push(nowMs);
    this.failureTimestamps.set(teamId, recent);
    if (recent.length >= this.circuitFailureThreshold) {
      this.degradedTenants.add(teamId);
    }
  }

  private assertGuards(teamId: string): void {
    if (this.isDegraded(teamId)) {
      throw new OfflineBriefcaseError(
        "CIRCUIT_BREAKER_OPEN",
        "Offline briefcase service is temporarily degraded for this tenant.",
        503,
        { teamId, degraded: true },
      );
    }
    const nowMs = this.now();
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: nowMs,
    };
    const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.rateLimitCapacity,
      existing.tokens + elapsedSec * this.rateLimitRefillPerSec,
    );
    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: nowMs });
      throw new OfflineBriefcaseError(
        "RATE_LIMITED",
        "Per-tenant offline briefcase rate limit exceeded.",
        429,
        { teamId },
      );
    }
    this.buckets.set(teamId, { tokens: refilled - 1, lastRefillMs: nowMs });
  }

  async listBundles(params: {
    teamId: string;
    status?: BriefcaseStatus;
    recipientUserId?: string;
    limit: number;
  }): Promise<{
    bundles: OfflineBriefcaseRecord[];
    degraded: boolean;
    featureId: string;
  }> {
    this.assertGuards(params.teamId);
    const bundles = await this.repository.list(params);
    return {
      bundles,
      degraded: this.degradedTenants.has(params.teamId),
      featureId: OFFLINE_BRIEFCASE_FEATURE_ID,
    };
  }

  async createBundle(params: {
    teamId: string;
    actorId: string;
    input: CreateBriefcaseInput;
    idempotencyKey?: string;
  }): Promise<{ bundle: OfflineBriefcaseRecord; deduplicated: boolean }> {
    this.assertGuards(params.teamId);
    const effectiveIdem =
      params.idempotencyKey ?? params.input.idempotencyKey ?? null;
    if (effectiveIdem) {
      const existing = await this.repository.findByIdempotencyKey(
        params.teamId,
        effectiveIdem,
      );
      if (existing) {
        return { bundle: existing, deduplicated: true };
      }
    }

    const bundleId = randomUUID();
    const envelope = encryptBriefcasePayload({
      teamId: params.teamId,
      documentId: params.input.documentId,
      plaintext: params.input.plaintextContent,
      explicitSecret: this.explicitSecret,
    });

    const leaseExpiresAtIso = new Date(
      this.now() + params.input.leaseTtlSeconds * 1000,
    ).toISOString();

    const leaseTokenSignature = signServerLeaseToken({
      teamId: params.teamId,
      bundleId,
      recipientUserId: params.input.recipientUserId,
      leaseExpiresAtIso,
      version: 1,
      explicitSecret: this.explicitSecret,
    });

    const execBriefDigest = sha256Hex(params.input.execBriefSummary);

    const created = await this.repository.create({
      id: bundleId,
      teamId: params.teamId,
      documentId: params.input.documentId,
      recipientUserId: params.input.recipientUserId,
      title: params.input.title,
      status: "ACTIVE",
      cipherAlgorithm: envelope.cipherAlgorithm,
      encryptedPayloadB64: envelope.encryptedPayloadB64,
      ivHex: envelope.ivHex,
      authTagHex: envelope.authTagHex,
      leaseTokenSignature,
      leaseExpiresAt: leaseExpiresAtIso,
      maxClockSkewSec: params.input.maxClockSkewSec,
      execBriefDigest,
      wipedAt: null,
      idempotencyKey: effectiveIdem,
      version: 1,
      deletedAt: null,
    });

    const usageIdem = `briefcase.create:${bundleId}:${effectiveIdem ?? "auto"}`;
    await this.repository.appendUsageEvent({
      teamId: params.teamId,
      bundleId: created.id,
      actorId: params.actorId,
      eventType: "BRIEFCASE_PROVISIONED",
      units: 1,
      idempotencyKey: usageIdem,
      eventHash: sha256Hex(
        `${params.teamId}|${created.id}|${usageIdem}|${execBriefDigest}`,
      ),
      metadataJson: {
        documentId: created.documentId,
        leaseExpiresAt: created.leaseExpiresAt,
      },
    });

    return { bundle: created, deduplicated: false };
  }

  async mutateBundle(params: {
    teamId: string;
    actorId: string;
    input: PatchBriefcaseInput;
  }): Promise<{
    bundle: OfflineBriefcaseRecord;
    decryptedPlaintext?: string;
    leaseVerified?: boolean;
  }> {
    this.assertGuards(params.teamId);
    const existing = await this.repository.findById(
      params.teamId,
      params.input.id,
    );
    if (!existing) {
      throw new OfflineBriefcaseError(
        "NOT_FOUND",
        "Offline briefcase bundle not found.",
        404,
      );
    }

    if (params.input.action === "DECRYPT_VERIFY") {
      if (existing.status === "WIPED" || existing.wipedAt) {
        throw new OfflineBriefcaseError(
          "BRIEFCASE_WIPED",
          "Offline briefcase has been remotely wiped and cannot be decrypted.",
          403,
        );
      }

      const serverNowMs = this.now();
      const expiresMs = Date.parse(existing.leaseExpiresAt);
      if (serverNowMs > expiresMs) {
        throw new OfflineBriefcaseError(
          "LEASE_EXPIRED",
          "Signed server lease has expired; key material wiped.",
          403,
        );
      }

      if (params.input.clientClockIso) {
        const clientMs = Date.parse(params.input.clientClockIso);
        const skewSec = Math.abs(serverNowMs - clientMs) / 1000;
        if (skewSec > existing.maxClockSkewSec) {
          throw new OfflineBriefcaseError(
            "CLOCK_SKEW_EXCEEDED",
            `Client clock skew (${Math.round(skewSec)}s) exceeds max allowed ${existing.maxClockSkewSec}s.`,
            403,
            { skewSec, maxClockSkewSec: existing.maxClockSkewSec },
          );
        }
      }

      const leaseVerified = verifyServerLeaseToken({
        teamId: existing.teamId,
        bundleId: existing.id,
        recipientUserId: existing.recipientUserId,
        leaseExpiresAtIso: existing.leaseExpiresAt,
        version: existing.version,
        signatureHex: existing.leaseTokenSignature,
        explicitSecret: this.explicitSecret,
      });
      if (!leaseVerified) {
        throw new OfflineBriefcaseError(
          "INVALID_LEASE_SIGNATURE",
          "Server lease HMAC signature verification failed.",
          403,
        );
      }

      const decryptedPlaintext = decryptBriefcasePayload({
        teamId: existing.teamId,
        documentId: existing.documentId,
        encryptedPayloadB64: existing.encryptedPayloadB64,
        ivHex: existing.ivHex,
        authTagHex: existing.authTagHex,
        explicitSecret: this.explicitSecret,
      });

      return { bundle: existing, decryptedPlaintext, leaseVerified: true };
    }

    if (params.input.action === "REMOTE_WIPE") {
      const wipedAtIso = new Date(this.now()).toISOString();
      const updated = await this.repository.updateWithOptimisticLock({
        teamId: params.teamId,
        id: existing.id,
        expectedVersion: params.input.expectedVersion,
        patch: {
          status: "WIPED",
          wipedAt: wipedAtIso,
          encryptedPayloadB64: "",
        },
      });
      if (!updated) {
        throw new OfflineBriefcaseError(
          "VERSION_CONFLICT",
          "Optimistic lock version mismatch on remote wipe.",
          409,
        );
      }
      const wipeKey = `briefcase.wipe:${existing.id}:v${updated.version}`;
      await this.repository.appendUsageEvent({
        teamId: params.teamId,
        bundleId: updated.id,
        actorId: params.actorId,
        eventType: "BRIEFCASE_REMOTE_WIPED",
        units: 1,
        idempotencyKey: wipeKey,
        eventHash: sha256Hex(
          `${params.teamId}|${updated.id}|${wipeKey}|${wipedAtIso}`,
        ),
        metadataJson: { reason: params.input.reason ?? "remote_expiry_wipe" },
      });
      return { bundle: updated };
    }

    // RENEW_LEASE
    if (existing.status === "WIPED" || existing.wipedAt) {
      throw new OfflineBriefcaseError(
        "BRIEFCASE_WIPED",
        "Cannot renew lease on a wiped briefcase.",
        409,
      );
    }
    const ttl = params.input.leaseTtlSeconds ?? 86_400;
    const nextExpiresAtIso = new Date(this.now() + ttl * 1000).toISOString();
    const nextVersion = existing.version + 1;
    const nextSig = signServerLeaseToken({
      teamId: params.teamId,
      bundleId: existing.id,
      recipientUserId: existing.recipientUserId,
      leaseExpiresAtIso: nextExpiresAtIso,
      version: nextVersion,
      explicitSecret: this.explicitSecret,
    });

    const updated = await this.repository.updateWithOptimisticLock({
      teamId: params.teamId,
      id: existing.id,
      expectedVersion: params.input.expectedVersion,
      patch: {
        status: "ACTIVE",
        leaseExpiresAt: nextExpiresAtIso,
        leaseTokenSignature: nextSig,
      },
    });
    if (!updated) {
      throw new OfflineBriefcaseError(
        "VERSION_CONFLICT",
        "Optimistic lock version mismatch on lease renewal.",
        409,
      );
    }
    return { bundle: updated };
  }

  async deleteBundle(params: {
    teamId: string;
    id: string;
  }): Promise<{ deleted: boolean; id: string }> {
    this.assertGuards(params.teamId);
    const deleted = await this.repository.deleteCascade(
      params.teamId,
      params.id,
    );
    if (!deleted) {
      throw new OfflineBriefcaseError(
        "NOT_FOUND",
        "Offline briefcase bundle not found.",
        404,
      );
    }
    return { deleted: true, id: params.id };
  }
}
