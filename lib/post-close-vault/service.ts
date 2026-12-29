import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeUsageEventHash,
  generateIdempotencyFallback,
  normalizeSha256Digest,
  resolvePostCloseVaultSecret,
  signVaultRecord,
} from "./crypto";
import type { PostCloseVaultRepository } from "./repository";
import {
  PostCloseVaultError,
  serializeVaultRecord,
  type CreatePostCloseVaultInput,
  type DeletePostCloseVaultInput,
  type EarnoutMilestone,
  type ListPostCloseVaultsOptions,
  type PostCloseUsageEventRecord,
  type PostCloseVaultRecord,
  type PostCloseVaultView,
  type UpdatePostCloseVaultInput,
} from "./types";

const SEVEN_YEARS_MS = 7 * 365 * 24 * 60 * 60 * 1000;

export function computeSevenYearRetentionUntil(from = new Date()): Date {
  return new Date(from.getTime() + SEVEN_YEARS_MS);
}

/**
 * DFS cycle detection on earnout milestone dependency DAG.
 * Rejects any cycle (including self-dependency) with 400 MILESTONE_DAG_CYCLE.
 */
export function assertMilestoneDagAcyclic(
  milestones: EarnoutMilestone[],
): void {
  const byId = new Map<string, EarnoutMilestone>();
  for (const milestone of milestones) {
    if (byId.has(milestone.id)) {
      throw new PostCloseVaultError({
        code: "DUPLICATE_MILESTONE_ID",
        httpStatus: 400,
        message: `Duplicate earnout milestone ID: "${milestone.id}".`,
      });
    }
    byId.set(milestone.id, milestone);
  }

  // 0 = unvisited, 1 = visiting (on DFS stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();

  const dfs = (id: string, stack: string[]): void => {
    const current = state.get(id) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      const cycleStart = stack.indexOf(id);
      const cyclePath =
        cycleStart >= 0 ? [...stack.slice(cycleStart), id] : [id];
      throw new PostCloseVaultError({
        code: "MILESTONE_DAG_CYCLE",
        httpStatus: 400,
        message: `Earnout milestone dependency cycle detected: ${cyclePath.join(" -> ")}.`,
        details: { cyclePath },
      });
    }

    state.set(id, 1);
    const node = byId.get(id);
    if (node) {
      for (const depId of node.dependsOn) {
        if (depId === id) {
          throw new PostCloseVaultError({
            code: "MILESTONE_DAG_CYCLE",
            httpStatus: 400,
            message: `Earnout milestone "${id}" cannot depend on itself.`,
            details: { cyclePath: [id, id] },
          });
        }
        if (byId.has(depId)) {
          dfs(depId, [...stack, id]);
        }
      }
    }
    state.set(id, 2);
  };

  for (const milestone of milestones) {
    if ((state.get(milestone.id) ?? 0) === 0) {
      dfs(milestone.id, []);
    }
  }
}

export interface PostCloseVaultServiceOptions {
  repository: PostCloseVaultRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => Date;
}

export class PostCloseVaultService {
  private readonly repository: PostCloseVaultRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();
  private readonly now: () => Date;

  constructor(options: PostCloseVaultServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => new Date());
  }

  private getSigningSecret(): string {
    return resolvePostCloseVaultSecret();
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now().getTime());
    if (!decision.allowed) {
      throw new PostCloseVaultError({
        code: "RATE_LIMIT_EXCEEDED",
        httpStatus: 429,
        message: "Too many requests for this tenant. Please retry shortly.",
        retryAfterSec: decision.retryAfterSec,
      });
    }
  }

  private enforceCircuitBreaker(teamId: string): void {
    if (
      this.circuitBreaker.isOpen(teamId, this.now().getTime()) ||
      this.degradedTenants.has(teamId)
    ) {
      throw new PostCloseVaultError({
        code: "CIRCUIT_BREAKER_OPEN",
        httpStatus: 503,
        message:
          "Post-close vault service is temporarily degraded for this tenant.",
        details: { degradedMode: true },
      });
    }
  }

  private async runWithResilience<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.enforceCircuitBreaker(teamId);
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      this.degradedTenants.delete(teamId);
      return result;
    } catch (error) {
      if (
        error instanceof PostCloseVaultError ||
        error instanceof EnvConfigError
      ) {
        throw error;
      }
      const opened = this.circuitBreaker.recordFailure(
        teamId,
        this.now().getTime(),
      );
      if (opened) {
        this.degradedTenants.add(teamId);
      }
      throw error;
    }
  }

  isTenantDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) ||
      this.circuitBreaker.isOpen(teamId, this.now().getTime())
    );
  }

  private toView(
    record: PostCloseVaultRecord,
    secret: string,
  ): PostCloseVaultView {
    return serializeVaultRecord(
      record,
      signVaultRecord(record, secret),
      this.isTenantDegraded(record.teamId),
    );
  }

  private async recordUsageEvent(params: {
    teamId: string;
    vaultId: string | null;
    actorId: string;
    eventType: string;
    units?: number;
    idempotencyKey?: string;
    metadataJson?: Record<string, unknown>;
    secret: string;
  }): Promise<PostCloseUsageEventRecord> {
    const idempotencyKey =
      params.idempotencyKey?.trim() ||
      generateIdempotencyFallback(params.eventType.toLowerCase());
    const metadataJson = params.metadataJson ?? {};
    const units = params.units ?? 1;
    const eventHash = computeUsageEventHash(
      {
        teamId: params.teamId,
        vaultId: params.vaultId,
        actorId: params.actorId,
        eventType: params.eventType,
        units,
        idempotencyKey,
        metadataJson,
      },
      params.secret,
    );
    return this.repository.appendUsageEvent({
      teamId: params.teamId,
      vaultId: params.vaultId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  async listVaults(
    options: ListPostCloseVaultsOptions,
  ): Promise<PostCloseVaultView[]> {
    this.enforceRateLimit(options.teamId);
    const secret = this.getSigningSecret();
    return this.runWithResilience(options.teamId, async () => {
      const records = await this.repository.list(options);
      return records.map((record) => this.toView(record, secret));
    });
  }

  async getVault(teamId: string, id: string): Promise<PostCloseVaultView> {
    this.enforceRateLimit(teamId);
    const secret = this.getSigningSecret();
    return this.runWithResilience(teamId, async () => {
      const record = await this.repository.findById(teamId, id);
      if (!record) {
        throw new PostCloseVaultError({
          code: "VAULT_NOT_FOUND",
          httpStatus: 404,
          message: `Post-close handover vault "${id}" not found.`,
        });
      }
      return this.toView(record, secret);
    });
  }

  async createVault(
    input: CreatePostCloseVaultInput,
  ): Promise<{ vault: PostCloseVaultView; deduplicated: boolean }> {
    this.enforceRateLimit(input.teamId);
    const secret = this.getSigningSecret();

    return this.runWithResilience(input.teamId, async () => {
      const milestones = input.earnoutMilestones ?? [];
      assertMilestoneDagAcyclic(milestones);

      const idempotencyKey = input.idempotencyKey?.trim() || null;
      if (idempotencyKey) {
        const existing = await this.repository.findByIdempotencyKey(
          input.teamId,
          idempotencyKey,
        );
        if (existing) {
          return {
            vault: this.toView(existing, secret),
            deduplicated: true,
          };
        }
      }

      const now = this.now();
      const retentionUntil = input.wormRetentionUntil
        ? new Date(input.wormRetentionUntil)
        : computeSevenYearRetentionUntil(now);
      if (Number.isNaN(retentionUntil.getTime())) {
        throw new PostCloseVaultError({
          code: "INVALID_RETENTION_DATE",
          httpStatus: 400,
          message: "wormRetentionUntil must be a valid ISO date.",
        });
      }

      const normalizedDigest = normalizeSha256Digest(input.closingBinderDigest);
      const created = await this.repository.create({
        teamId: input.teamId,
        dealId: input.dealId.trim(),
        title: input.title.trim(),
        status: input.status ?? (input.wormSealed ? "SEALED" : "DRAFT"),
        storageTier: input.storageTier ?? "R2_COLD_ARCHIVE",
        wormSealed: input.wormSealed ?? false,
        wormRetentionUntil: retentionUntil,
        closingBinderDigest: normalizedDigest,
        covenantsJson: input.covenants ?? [],
        earnoutMilestonesJson: milestones,
        idempotencyKey,
        version: 1,
      });

      await this.recordUsageEvent({
        teamId: input.teamId,
        vaultId: created.id,
        actorId: input.actorId,
        eventType: created.wormSealed
          ? "VAULT_CREATED_SEALED"
          : "VAULT_CREATED",
        units: 1,
        idempotencyKey: idempotencyKey ? `create:${idempotencyKey}` : undefined,
        metadataJson: {
          dealId: created.dealId,
          storageTier: created.storageTier,
          wormSealed: created.wormSealed,
          closingBinderDigest: created.closingBinderDigest,
        },
        secret,
      });

      return {
        vault: this.toView(created, secret),
        deduplicated: false,
      };
    });
  }

  async updateVault(
    input: UpdatePostCloseVaultInput,
  ): Promise<PostCloseVaultView> {
    this.enforceRateLimit(input.teamId);
    const secret = this.getSigningSecret();

    return this.runWithResilience(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new PostCloseVaultError({
          code: "VAULT_NOT_FOUND",
          httpStatus: 404,
          message: `Post-close handover vault "${input.id}" not found.`,
        });
      }

      if (existing.version !== input.expectedVersion) {
        throw new PostCloseVaultError({
          code: "OPTIMISTIC_LOCK_CONFLICT",
          httpStatus: 409,
          message: `Version mismatch: expected ${input.expectedVersion}, actual ${existing.version}.`,
          details: {
            expectedVersion: input.expectedVersion,
            actualVersion: existing.version,
          },
        });
      }

      if (input.earnoutMilestones !== undefined) {
        assertMilestoneDagAcyclic(input.earnoutMilestones);
      }

      const nextDigest =
        input.closingBinderDigest !== undefined
          ? normalizeSha256Digest(input.closingBinderDigest)
          : undefined;

      // Enforce 7-year WORM retention lock: once sealed, closingBinderDigest cannot be mutated
      if (
        existing.wormSealed &&
        nextDigest !== undefined &&
        nextDigest !== existing.closingBinderDigest
      ) {
        throw new PostCloseVaultError({
          code: "WORM_RETENTION_LOCKED",
          httpStatus: 409,
          message:
            "Vault is WORM-sealed; closingBinderDigest cannot be mutated during retention.",
          details: {
            wormRetentionUntil: existing.wormRetentionUntil.toISOString(),
          },
        });
      }

      if (existing.wormSealed && input.wormSealed === false) {
        throw new PostCloseVaultError({
          code: "WORM_RETENTION_LOCKED",
          httpStatus: 409,
          message: "Vault is WORM-sealed and cannot be unsealed.",
          details: {
            wormRetentionUntil: existing.wormRetentionUntil.toISOString(),
          },
        });
      }

      let nextRetentionUntil: Date | undefined;
      if (input.wormRetentionUntil !== undefined) {
        nextRetentionUntil = new Date(input.wormRetentionUntil);
        if (Number.isNaN(nextRetentionUntil.getTime())) {
          throw new PostCloseVaultError({
            code: "INVALID_RETENTION_DATE",
            httpStatus: 400,
            message: "wormRetentionUntil must be a valid ISO date.",
          });
        }
        if (
          existing.wormSealed &&
          nextRetentionUntil.getTime() < existing.wormRetentionUntil.getTime()
        ) {
          throw new PostCloseVaultError({
            code: "WORM_RETENTION_LOCKED",
            httpStatus: 409,
            message:
              "Cannot shorten wormRetentionUntil on a WORM-sealed vault.",
            details: {
              wormRetentionUntil: existing.wormRetentionUntil.toISOString(),
            },
          });
        }
      }

      const updated = await this.repository.updateOptimistic({
        teamId: input.teamId,
        id: input.id,
        expectedVersion: input.expectedVersion,
        title: input.title?.trim(),
        status:
          input.status ??
          (input.wormSealed && !existing.wormSealed ? "SEALED" : undefined),
        storageTier: input.storageTier,
        wormSealed: input.wormSealed,
        wormRetentionUntil: nextRetentionUntil,
        closingBinderDigest: nextDigest,
        covenantsJson: input.covenants,
        earnoutMilestonesJson: input.earnoutMilestones,
      });

      if (!updated) {
        throw new PostCloseVaultError({
          code: "OPTIMISTIC_LOCK_CONFLICT",
          httpStatus: 409,
          message: "Concurrent modification detected. Reload and retry.",
        });
      }

      await this.recordUsageEvent({
        teamId: input.teamId,
        vaultId: updated.id,
        actorId: input.actorId,
        eventType:
          !existing.wormSealed && updated.wormSealed
            ? "VAULT_WORM_SEALED"
            : "VAULT_UPDATED",
        units: 1,
        idempotencyKey: input.idempotencyKey
          ? `update:${input.idempotencyKey}:v${updated.version}`
          : undefined,
        metadataJson: {
          version: updated.version,
          storageTier: updated.storageTier,
          wormSealed: updated.wormSealed,
        },
        secret,
      });

      return this.toView(updated, secret);
    });
  }

  async deleteVault(
    input: DeletePostCloseVaultInput,
  ): Promise<{ deleted: true; id: string }> {
    this.enforceRateLimit(input.teamId);
    const secret = this.getSigningSecret();

    return this.runWithResilience(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new PostCloseVaultError({
          code: "VAULT_NOT_FOUND",
          httpStatus: 404,
          message: `Post-close handover vault "${input.id}" not found.`,
        });
      }

      if (existing.version !== input.expectedVersion) {
        throw new PostCloseVaultError({
          code: "OPTIMISTIC_LOCK_CONFLICT",
          httpStatus: 409,
          message: `Version mismatch: expected ${input.expectedVersion}, actual ${existing.version}.`,
        });
      }

      const now = this.now();
      if (
        existing.wormSealed &&
        now.getTime() < existing.wormRetentionUntil.getTime()
      ) {
        throw new PostCloseVaultError({
          code: "WORM_RETENTION_LOCKED",
          httpStatus: 409,
          message: `Vault is WORM-sealed until ${existing.wormRetentionUntil.toISOString()} and cannot be deleted prematurely.`,
          details: {
            wormRetentionUntil: existing.wormRetentionUntil.toISOString(),
          },
        });
      }

      const deleted = await this.repository.deleteCascading(
        input.teamId,
        input.id,
        input.expectedVersion,
      );
      if (!deleted) {
        throw new PostCloseVaultError({
          code: "OPTIMISTIC_LOCK_CONFLICT",
          httpStatus: 409,
          message: "Concurrent modification detected. Reload and retry.",
        });
      }

      await this.recordUsageEvent({
        teamId: input.teamId,
        vaultId: null,
        actorId: input.actorId,
        eventType: "VAULT_DELETED",
        units: 1,
        idempotencyKey: input.idempotencyKey
          ? `delete:${input.idempotencyKey}`
          : undefined,
        metadataJson: {
          deletedVaultId: input.id,
          dealId: existing.dealId,
        },
        secret,
      });

      return { deleted: true, id: input.id };
    });
  }

  async listUsageEvents(
    teamId: string,
    vaultId?: string,
  ): Promise<PostCloseUsageEventRecord[]> {
    this.enforceRateLimit(teamId);
    this.getSigningSecret();
    return this.runWithResilience(teamId, async () => {
      return this.repository.listUsageEvents(teamId, vaultId);
    });
  }
}
