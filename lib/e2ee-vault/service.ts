import type {
  AuthenticatedTeamContext,
  TeamMemberRole,
} from "@/lib/api/v2/docusend-auth";
import {
  type CloudEventEnvelope,
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeVaultAuditChecksum } from "./crypto";
import type { E2eeVaultRepository } from "./repository";
import {
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  type CreateVaultEntryInput,
  type DeleteVaultEntryInput,
  type ListVaultEntriesQuery,
  type RebacCheckInput,
  type RebacCheckResult,
  type SecurityAuditLedgerRecord,
  type UpdateVaultEntryInput,
  type VaultAction,
  type VaultDeleteResult,
  type VaultEventData,
  type VaultListResult,
  type VaultMutationResult,
} from "./types";

export class E2eeVaultServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "E2eeVaultServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}

const ROLE_RELATION_MAP: Record<
  TeamMemberRole,
  { relation: string; allowedActions: readonly VaultAction[] }
> = {
  ADMIN: {
    relation: "owner",
    allowedActions: ["read", "seal", "update", "revoke", "delete"],
  },
  MANAGER: {
    relation: "custodian",
    allowedActions: ["read", "seal", "update", "revoke"],
  },
  MEMBER: {
    relation: "contributor",
    allowedActions: ["read", "seal"],
  },
};

/**
 * Zanzibar-style relationship-based access control (ReBAC) decision evaluator
 * for sensitive vault tuples: `vault:<teamId>:<vaultId>#<relation>@user:<userId>`.
 */
export function evaluateVaultRebac(input: RebacCheckInput): RebacCheckResult {
  const principal = `user:${input.userId}`;
  const policy = ROLE_RELATION_MAP[input.role];

  if (!input.teamId.trim() || !input.vaultId.trim()) {
    return {
      decision: "DENY",
      relation: "none",
      principal,
      reason: "Vault namespace or team identifier is missing.",
    };
  }

  // Reject cross-tenant prefixed vault identifiers (e.g. "team:<otherTeam>:vault")
  if (
    input.vaultId.startsWith("team:") &&
    !input.vaultId.startsWith(`team:${input.teamId}:`)
  ) {
    return {
      decision: "DENY",
      relation: "cross_tenant_denied",
      principal,
      reason: `Vault "${input.vaultId}" belongs to a different tenant namespace.`,
    };
  }

  if (!policy || !policy.allowedActions.includes(input.action)) {
    return {
      decision: "DENY",
      relation: policy?.relation ?? "none",
      principal,
      reason: `Relation "${policy?.relation ?? "none"}" does not grant "${input.action}" on vault:${input.teamId}:${input.vaultId}.`,
    };
  }

  return {
    decision: "ALLOW",
    relation: policy.relation,
    principal,
    reason: `Tuple vault:${input.teamId}:${input.vaultId}#${policy.relation}@${principal} grants "${input.action}".`,
  };
}

export function buildVaultCloudEvent(
  operation: "created" | "updated" | "deleted",
  record: SecurityAuditLedgerRecord,
): CloudEventEnvelope<VaultEventData> {
  return createCloudEvent<VaultEventData>({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: `team/${record.teamId}/vault/${record.vaultId}/ledger/${record.id}`,
    data: {
      featureId: FEATURE_ID,
      operation,
      id: record.id,
      teamId: record.teamId,
      vaultId: record.vaultId,
      status: record.status,
      version: record.version,
      keyWrapAlgo: record.keyWrapAlgo,
      ciphertextHash: record.ciphertextHash,
      rebacDecision: record.rebacDecision,
      actorPrincipal: record.actorPrincipal,
      auditChecksum: record.auditChecksum,
    },
  });
}

function isPrismaUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export interface E2eeVaultServiceOptions {
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class E2eeVaultService {
  private readonly repository: E2eeVaultRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(
    repository: E2eeVaultRepository,
    options?: E2eeVaultServiceOptions,
  ) {
    this.repository = repository;
    this.circuitBreaker =
      options?.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options?.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options?.signingSecret;
    this.now = options?.now ?? (() => Date.now());
  }

  private assertTenantIsolation(
    auth: AuthenticatedTeamContext,
    targetTeamId: string,
  ): void {
    if (auth.teamId !== targetTeamId) {
      throw new E2eeVaultServiceError(
        403,
        "TENANT_MISMATCH",
        "Forbidden: authenticated team context does not match requested teamId.",
      );
    }
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new E2eeVaultServiceError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many vault requests for this team. Please retry later.",
        {
          retryAfterSec: decision.retryAfterSec,
          details: { remaining: decision.remaining },
        },
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new E2eeVaultServiceError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "Vault service is temporarily degraded due to repeated persistence failures.",
      );
    }
  }

  private async runWithCircuitBreaker<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.assertCircuitClosed(teamId);
    try {
      const result = await operation();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof E2eeVaultServiceError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  private assertRebac(
    auth: AuthenticatedTeamContext,
    vaultId: string,
    action: VaultAction,
  ): RebacCheckResult {
    const rebac = evaluateVaultRebac({
      teamId: auth.teamId,
      userId: auth.userId,
      role: auth.role,
      vaultId,
      action,
    });
    if (rebac.decision !== "ALLOW") {
      throw new E2eeVaultServiceError(
        403,
        "REBAC_DENIED",
        `Forbidden: ${rebac.reason}`,
        {
          details: {
            relation: rebac.relation,
            principal: rebac.principal,
            action,
          },
        },
      );
    }
    return rebac;
  }

  async listEntries(
    auth: AuthenticatedTeamContext,
    query: ListVaultEntriesQuery,
  ): Promise<VaultListResult> {
    this.assertTenantIsolation(auth, query.teamId);
    this.enforceRateLimit(auth.teamId);
    this.assertRebac(auth, query.vaultId ?? "*", "read");

    const { items, total } = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.list(query),
    );

    return {
      items,
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async createEntry(
    auth: AuthenticatedTeamContext,
    input: CreateVaultEntryInput,
  ): Promise<VaultMutationResult> {
    this.assertTenantIsolation(auth, input.teamId);
    this.enforceRateLimit(auth.teamId);
    const rebac = this.assertRebac(auth, input.vaultId, "seal");

    const normalizedHash = input.ciphertextHash.toLowerCase();
    const keyWrapAlgo = input.keyWrapAlgo ?? "AES-256-GCM";
    const status = input.status ?? "SEALED";
    const actorPrincipal = input.actorPrincipal ?? `user:${auth.userId}`;
    const payloadJson = input.payloadJson ?? {};

    const existing = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.findByIdempotencyKey(auth.teamId, input.idempotencyKey),
    );

    if (existing) {
      if (
        existing.vaultId !== input.vaultId ||
        existing.ciphertextHash.toLowerCase() !== normalizedHash
      ) {
        throw new E2eeVaultServiceError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "Idempotency key already used with a different vaultId or ciphertextHash.",
        );
      }
      return {
        record: existing,
        idempotentReplay: true,
        event: buildVaultCloudEvent("created", existing),
      };
    }

    const auditChecksum = computeVaultAuditChecksum(
      {
        teamId: auth.teamId,
        idempotencyKey: input.idempotencyKey,
        vaultId: input.vaultId,
        keyWrapAlgo,
        ciphertextHash: normalizedHash,
        rebacDecision: rebac.decision,
        actorPrincipal,
        status,
        version: 1,
      },
      this.signingSecret,
    );

    try {
      const created = await this.runWithCircuitBreaker(auth.teamId, () =>
        this.repository.create({
          teamId: auth.teamId,
          idempotencyKey: input.idempotencyKey,
          vaultId: input.vaultId,
          keyWrapAlgo,
          ciphertextHash: normalizedHash,
          rebacDecision: rebac.decision,
          actorPrincipal,
          status,
          version: 1,
          auditChecksum,
          payloadJson,
          createdByUserId: input.createdByUserId,
        }),
      );

      return {
        record: created,
        idempotentReplay: false,
        event: buildVaultCloudEvent("created", created),
      };
    } catch (error) {
      if (isPrismaUniqueConstraintError(error)) {
        const raced = await this.repository.findByIdempotencyKey(
          auth.teamId,
          input.idempotencyKey,
        );
        if (
          raced &&
          raced.vaultId === input.vaultId &&
          raced.ciphertextHash.toLowerCase() === normalizedHash
        ) {
          return {
            record: raced,
            idempotentReplay: true,
            event: buildVaultCloudEvent("created", raced),
          };
        }
        throw new E2eeVaultServiceError(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "Idempotency key conflict detected during concurrent write.",
        );
      }
      throw error;
    }
  }

  async updateEntry(
    auth: AuthenticatedTeamContext,
    input: UpdateVaultEntryInput,
  ): Promise<VaultMutationResult> {
    this.assertTenantIsolation(auth, input.teamId);
    this.enforceRateLimit(auth.teamId);

    const existing = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.findById(auth.teamId, input.id),
    );

    if (!existing) {
      throw new E2eeVaultServiceError(
        404,
        "VAULT_ENTRY_NOT_FOUND",
        `Vault audit ledger entry "${input.id}" was not found for this team.`,
      );
    }

    const action: VaultAction =
      input.status === "REVOKED" ? "revoke" : "update";
    this.assertRebac(auth, existing.vaultId, action);

    if (existing.version !== input.expectedVersion) {
      throw new E2eeVaultServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
        {
          details: {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    const nextStatus = input.status ?? existing.status;
    const nextKeyWrapAlgo = input.keyWrapAlgo ?? existing.keyWrapAlgo;
    const nextCiphertextHash = (
      input.ciphertextHash ?? existing.ciphertextHash
    ).toLowerCase();
    const nextPayloadJson = input.payloadJson ?? existing.payloadJson;
    const nextVersion = existing.version + 1;

    const nextChecksum = computeVaultAuditChecksum(
      {
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        vaultId: existing.vaultId,
        keyWrapAlgo: nextKeyWrapAlgo,
        ciphertextHash: nextCiphertextHash,
        rebacDecision: existing.rebacDecision,
        actorPrincipal: existing.actorPrincipal,
        status: nextStatus,
        version: nextVersion,
      },
      this.signingSecret,
    );

    const updated = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.updateWithOptimisticLock({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        status: nextStatus,
        keyWrapAlgo: nextKeyWrapAlgo,
        ciphertextHash: nextCiphertextHash,
        auditChecksum: nextChecksum,
        payloadJson: nextPayloadJson,
      }),
    );

    if (!updated) {
      throw new E2eeVaultServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Concurrent modification detected; reload the vault entry and retry.",
      );
    }

    return {
      record: updated,
      idempotentReplay: false,
      event: buildVaultCloudEvent("updated", updated),
    };
  }

  async deleteEntry(
    auth: AuthenticatedTeamContext,
    input: DeleteVaultEntryInput,
  ): Promise<VaultDeleteResult> {
    this.assertTenantIsolation(auth, input.teamId);
    this.enforceRateLimit(auth.teamId);

    const existing = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.findById(auth.teamId, input.id),
    );

    if (!existing) {
      throw new E2eeVaultServiceError(
        404,
        "VAULT_ENTRY_NOT_FOUND",
        `Vault audit ledger entry "${input.id}" was not found for this team.`,
      );
    }

    this.assertRebac(auth, existing.vaultId, "delete");

    if (
      input.expectedVersion !== undefined &&
      existing.version !== input.expectedVersion
    ) {
      throw new E2eeVaultServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected version ${input.expectedVersion}, current version is ${existing.version}.`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(auth.teamId, () =>
      this.repository.deleteById(
        auth.teamId,
        existing.id,
        input.expectedVersion,
      ),
    );

    if (!deleted) {
      throw new E2eeVaultServiceError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        "Vault entry could not be deleted due to a concurrent update or deletion.",
      );
    }

    return {
      deleted: true,
      id: existing.id,
      teamId: existing.teamId,
      vaultId: existing.vaultId,
      event: buildVaultCloudEvent("deleted", existing),
    };
  }
}
