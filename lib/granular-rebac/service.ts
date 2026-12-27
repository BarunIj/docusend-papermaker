import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import {
  computePolicyAuditChecksum,
  verifyPolicyAuditChecksum,
} from "./crypto";
import {
  type GranularRebacRepository,
  PrismaGranularRebacRepository,
} from "./repository";
import type {
  CreateGranularRebacInput,
  DeleteGranularRebacInput,
  ListGranularRebacQuery,
  UpdateGranularRebacInput,
} from "./schema";
import {
  GRANULAR_REBAC_EVENT_SOURCE,
  GRANULAR_REBAC_EVENT_TYPE,
  type GranularRebacCloudEvent,
  type GranularRebacCloudEventData,
  type GranularRebacDeleteResult,
  GranularRebacError,
  type GranularRebacMutationResult,
  type GranularRebacPayload,
  type GranularRebacPolicyRecord,
  REBAC_PERMISSION_ALL_MASK,
  REBAC_PERMISSION_BITS,
  RELATION_DEFAULT_PERMISSION_MASK,
  type RebacEvaluationResult,
  type RebacPermissionName,
  type RebacResourceType,
} from "./types";

const ORDERED_PERMISSION_ENTRIES = Object.entries(REBAC_PERMISSION_BITS) as [
  RebacPermissionName,
  number,
][];

export function decodePermissionMask(mask: number): RebacPermissionName[] {
  const normalized = mask & REBAC_PERMISSION_ALL_MASK;
  const granted: RebacPermissionName[] = [];
  for (const [name, bit] of ORDERED_PERMISSION_ENTRIES) {
    if ((normalized & bit) === bit) {
      granted.push(name);
    }
  }
  return granted;
}

export function encodePermissionMask(
  permissions: RebacPermissionName[],
): number {
  let mask = 0;
  for (const perm of permissions) {
    mask |= REBAC_PERMISSION_BITS[perm] ?? 0;
  }
  return mask & REBAC_PERMISSION_ALL_MASK;
}

function isPolicyExpired(
  policy: GranularRebacPolicyRecord,
  nowMs: number,
): boolean {
  const expiresAt = policy.payloadJson?.expiresAt;
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  if (Number.isNaN(parsed)) return false;
  return parsed <= nowMs;
}

export function evaluateEffectivePermissions(params: {
  teamId: string;
  principalId: string;
  resourceType: RebacResourceType;
  resourceId: string;
  parentFolderId?: string | null;
  directPolicies: GranularRebacPolicyRecord[];
  inheritedFolderPolicies?: GranularRebacPolicyRecord[];
  requiredMask?: number;
  nowMs?: number;
}): RebacEvaluationResult {
  const nowMs = params.nowMs ?? Date.now();
  const requiredMask =
    (params.requiredMask ?? REBAC_PERMISSION_BITS.VIEW) &
    REBAC_PERMISSION_ALL_MASK;

  const activeDirect = params.directPolicies.filter(
    (p) => p.status === "ACTIVE" && !isPolicyExpired(p, nowMs),
  );
  const inheritanceBlocked = activeDirect.some(
    (p) => p.payloadJson?.inheritFromParent === false,
  );

  const activeInherited =
    params.resourceType === "FILE" && !inheritanceBlocked
      ? (params.inheritedFolderPolicies ?? []).filter(
          (p) => p.status === "ACTIVE" && !isPolicyExpired(p, nowMs),
        )
      : [];

  let allowMask = 0;
  let denyMask = 0;
  const directPolicyIds: string[] = [];
  const inheritedFromPolicyIds: string[] = [];

  for (const policy of activeInherited) {
    allowMask |= policy.permissionMask & REBAC_PERMISSION_ALL_MASK;
    if (typeof policy.payloadJson?.denyMask === "number") {
      denyMask |= policy.payloadJson.denyMask & REBAC_PERMISSION_ALL_MASK;
    }
    inheritedFromPolicyIds.push(policy.id);
  }

  for (const policy of activeDirect) {
    allowMask |= policy.permissionMask & REBAC_PERMISSION_ALL_MASK;
    if (typeof policy.payloadJson?.denyMask === "number") {
      denyMask |= policy.payloadJson.denyMask & REBAC_PERMISSION_ALL_MASK;
    }
    directPolicyIds.push(policy.id);
  }

  const effectiveMask = allowMask & ~denyMask & REBAC_PERMISSION_ALL_MASK;
  const allowed = (effectiveMask & requiredMask) === requiredMask;

  return {
    teamId: params.teamId,
    principalId: params.principalId,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    parentFolderId: params.parentFolderId ?? null,
    effectiveMask,
    denyMask,
    requiredMask,
    allowed,
    grantedPermissions: decodePermissionMask(effectiveMask),
    deniedPermissions: decodePermissionMask(denyMask),
    directPolicyIds,
    inheritedFromPolicyIds,
  };
}

export interface BackoffOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  randomFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

function isNonRetryableError(error: unknown): boolean {
  if (error instanceof GranularRebacError) return true;
  if (error instanceof EnvConfigError) return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  ) {
    return true;
  }
  return false;
}

export async function executeWithExponentialJitterBackoff<T>(
  operation: () => Promise<T>,
  options?: BackoffOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 25);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 500);
  const randomFn = options?.randomFn ?? Math.random;
  const sleepFn =
    options?.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || isNonRetryableError(error)) {
        throw error;
      }
      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const jitterFactor = 0.5 + 0.5 * randomFn();
      const delayMs = Math.max(1, Math.round(expDelay * jitterFactor));
      await sleepFn(delayMs);
    }
  }
  throw lastError;
}

export function buildGranularRebacCloudEvent(
  data: GranularRebacCloudEventData,
): GranularRebacCloudEvent {
  return createCloudEvent<GranularRebacCloudEventData>({
    type: GRANULAR_REBAC_EVENT_TYPE,
    source: GRANULAR_REBAC_EVENT_SOURCE,
    subject: `${data.teamId}/${data.resourceType.toLowerCase()}/${data.resourceId}/${data.policyId}`,
    data,
  });
}

export interface GranularRebacServiceOptions {
  repository?: GranularRebacRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  backoff?: BackoffOptions;
  nowMs?: () => number;
}

export class GranularRebacService {
  private readonly repository: GranularRebacRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly backoff?: BackoffOptions;
  private readonly nowMs: () => number;

  constructor(options?: GranularRebacServiceOptions) {
    this.repository =
      options?.repository ?? new PrismaGranularRebacRepository();
    this.circuitBreaker =
      options?.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options?.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.backoff = options?.backoff;
    this.nowMs = options?.nowMs ?? (() => Date.now());
  }

  private assertTenantGuards(teamId: string): void {
    const now = this.nowMs();
    const rate = this.rateLimiter.consume(teamId, 1, now);
    if (!rate.allowed) {
      throw new GranularRebacError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team "${teamId}". Retry after ${rate.retryAfterSec}s.`,
        {
          retryAfterSec: rate.retryAfterSec,
          details: {
            remaining: rate.remaining,
            retryAfterSec: rate.retryAfterSec,
          },
        },
      );
    }

    if (this.circuitBreaker.isOpen(teamId, now)) {
      throw new GranularRebacError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        `Granular ReBAC service circuit breaker is temporarily open for team "${teamId}".`,
      );
    }
  }

  private async runProtected<T>(
    teamId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.assertTenantGuards(teamId);
    try {
      const result = await executeWithExponentialJitterBackoff(
        operation,
        this.backoff,
      );
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (
        !(error instanceof GranularRebacError) &&
        !(error instanceof EnvConfigError)
      ) {
        this.circuitBreaker.recordFailure(teamId, this.nowMs());
      }
      throw error;
    }
  }

  async listPolicies(query: ListGranularRebacQuery): Promise<{
    policies: GranularRebacPolicyRecord[];
    evaluation?: RebacEvaluationResult;
  }> {
    return this.runProtected(query.teamId, async () => {
      const policies = await this.repository.list({
        teamId: query.teamId,
        id: query.id,
        resourceType: query.resourceType,
        resourceId: query.resourceId,
        principalId: query.principalId,
        status: query.status,
        limit: query.limit,
      });

      if (
        query.evaluate &&
        query.principalId &&
        query.resourceType &&
        query.resourceId
      ) {
        const evaluation = await this.computeEvaluation({
          teamId: query.teamId,
          principalId: query.principalId,
          resourceType: query.resourceType,
          resourceId: query.resourceId,
          parentFolderId: query.parentFolderId,
          requiredMask: query.requiredMask,
        });
        return { policies, evaluation };
      }

      return { policies };
    });
  }

  async evaluateAccess(params: {
    teamId: string;
    principalId: string;
    resourceType: RebacResourceType;
    resourceId: string;
    parentFolderId?: string | null;
    requiredMask?: number;
  }): Promise<RebacEvaluationResult> {
    return this.runProtected(params.teamId, () =>
      this.computeEvaluation(params),
    );
  }

  private async computeEvaluation(params: {
    teamId: string;
    principalId: string;
    resourceType: RebacResourceType;
    resourceId: string;
    parentFolderId?: string | null;
    requiredMask?: number;
  }): Promise<RebacEvaluationResult> {
    const initialRecords = await this.repository.findForEvaluation({
      teamId: params.teamId,
      principalId: params.principalId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      parentFolderId: params.parentFolderId,
    });

    const directPolicies = initialRecords.filter(
      (r) =>
        r.resourceType === params.resourceType &&
        r.resourceId === params.resourceId,
    );

    let resolvedParentFolderId = params.parentFolderId ?? null;
    if (!resolvedParentFolderId && params.resourceType === "FILE") {
      const withParent = directPolicies.find(
        (p) =>
          typeof p.payloadJson?.parentFolderId === "string" &&
          p.payloadJson.parentFolderId.length > 0,
      );
      resolvedParentFolderId = withParent?.payloadJson?.parentFolderId ?? null;
    }

    let inheritedFolderPolicies = initialRecords.filter(
      (r) =>
        params.resourceType === "FILE" &&
        resolvedParentFolderId !== null &&
        r.resourceType === "FOLDER" &&
        r.resourceId === resolvedParentFolderId,
    );

    if (
      params.resourceType === "FILE" &&
      resolvedParentFolderId &&
      resolvedParentFolderId !== params.parentFolderId
    ) {
      const folderRecords = await this.repository.findForEvaluation({
        teamId: params.teamId,
        principalId: params.principalId,
        resourceType: "FOLDER",
        resourceId: resolvedParentFolderId,
      });
      inheritedFolderPolicies = folderRecords.filter(
        (r) =>
          r.resourceType === "FOLDER" &&
          r.resourceId === resolvedParentFolderId,
      );
    }

    return evaluateEffectivePermissions({
      teamId: params.teamId,
      principalId: params.principalId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      parentFolderId: resolvedParentFolderId,
      directPolicies,
      inheritedFolderPolicies,
      requiredMask: params.requiredMask,
      nowMs: this.nowMs(),
    });
  }

  async createPolicy(
    input: CreateGranularRebacInput,
    actorUserId: string,
  ): Promise<GranularRebacMutationResult> {
    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const signatureVerified = verifyPolicyAuditChecksum(
          {
            teamId: existing.teamId,
            idempotencyKey: existing.idempotencyKey,
            resourceType: existing.resourceType,
            resourceId: existing.resourceId,
            principalId: existing.principalId,
            relation: existing.relation,
            permissionMask: existing.permissionMask,
            status: existing.status,
            version: existing.version,
            payloadJson: existing.payloadJson,
            createdByUserId: existing.createdByUserId,
          },
          existing.auditChecksum,
        );
        const cloudEvent = buildGranularRebacCloudEvent({
          action: "REPLAYED",
          teamId: existing.teamId,
          policyId: existing.id,
          resourceType: existing.resourceType,
          resourceId: existing.resourceId,
          principalId: existing.principalId,
          relation: existing.relation,
          permissionMask: existing.permissionMask,
          status: existing.status,
          version: existing.version,
          auditChecksum: existing.auditChecksum,
          actorUserId,
          idempotentReplay: true,
        });
        return {
          policy: existing,
          idempotentReplay: true,
          signatureVerified,
          cloudEvent,
        };
      }

      const permissionMask =
        input.permissionMask ??
        RELATION_DEFAULT_PERMISSION_MASK[input.relation];
      const status = input.status ?? "ACTIVE";
      const payloadJson: GranularRebacPayload = input.payloadJson ?? {};
      const version = 1;

      const auditChecksum = computePolicyAuditChecksum({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        principalId: input.principalId,
        relation: input.relation,
        permissionMask,
        status,
        version,
        payloadJson,
        createdByUserId: actorUserId,
      });

      let policy: GranularRebacPolicyRecord;
      try {
        policy = await this.repository.create({
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          principalId: input.principalId,
          relation: input.relation,
          permissionMask,
          status,
          version,
          auditChecksum,
          payloadJson,
          createdByUserId: actorUserId,
        });
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: string }).code === "P2002"
        ) {
          const raced = await this.repository.findByIdempotencyKey(
            input.teamId,
            input.idempotencyKey,
          );
          if (raced) {
            const cloudEvent = buildGranularRebacCloudEvent({
              action: "REPLAYED",
              teamId: raced.teamId,
              policyId: raced.id,
              resourceType: raced.resourceType,
              resourceId: raced.resourceId,
              principalId: raced.principalId,
              relation: raced.relation,
              permissionMask: raced.permissionMask,
              status: raced.status,
              version: raced.version,
              auditChecksum: raced.auditChecksum,
              actorUserId,
              idempotentReplay: true,
            });
            return {
              policy: raced,
              idempotentReplay: true,
              signatureVerified: true,
              cloudEvent,
            };
          }
        }
        throw error;
      }

      const cloudEvent = buildGranularRebacCloudEvent({
        action: "CREATED",
        teamId: policy.teamId,
        policyId: policy.id,
        resourceType: policy.resourceType,
        resourceId: policy.resourceId,
        principalId: policy.principalId,
        relation: policy.relation,
        permissionMask: policy.permissionMask,
        status: policy.status,
        version: policy.version,
        auditChecksum: policy.auditChecksum,
        actorUserId,
        idempotentReplay: false,
      });

      return {
        policy,
        idempotentReplay: false,
        signatureVerified: true,
        cloudEvent,
      };
    });
  }

  async updatePolicy(
    input: UpdateGranularRebacInput,
    actorUserId: string,
  ): Promise<GranularRebacMutationResult> {
    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new GranularRebacError(
          404,
          "POLICY_NOT_FOUND",
          `Granular ReBAC policy "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new GranularRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict: expected version ${input.expectedVersion}, but current version is ${existing.version}.`,
          {
            details: {
              expectedVersion: input.expectedVersion,
              currentVersion: existing.version,
            },
          },
        );
      }

      const nextRelation = input.relation ?? existing.relation;
      const nextPermissionMask =
        input.permissionMask ??
        (input.relation !== undefined
          ? RELATION_DEFAULT_PERMISSION_MASK[input.relation]
          : existing.permissionMask);
      const nextStatus = input.status ?? existing.status;
      const nextPayloadJson: GranularRebacPayload =
        input.payloadJson !== undefined
          ? { ...existing.payloadJson, ...input.payloadJson }
          : existing.payloadJson;
      const nextVersion = existing.version + 1;

      const auditChecksum = computePolicyAuditChecksum({
        teamId: existing.teamId,
        idempotencyKey: existing.idempotencyKey,
        resourceType: existing.resourceType,
        resourceId: existing.resourceId,
        principalId: existing.principalId,
        relation: nextRelation,
        permissionMask: nextPermissionMask,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayloadJson,
        createdByUserId: existing.createdByUserId,
      });

      const updated = await this.repository.updateWithVersion({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        relation: nextRelation,
        permissionMask: nextPermissionMask,
        status: nextStatus,
        version: nextVersion,
        auditChecksum,
        payloadJson: nextPayloadJson,
      });

      if (!updated) {
        throw new GranularRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Concurrent modification detected for policy "${input.id}". Please retry with the latest version.`,
        );
      }

      const cloudEvent = buildGranularRebacCloudEvent({
        action: "UPDATED",
        teamId: updated.teamId,
        policyId: updated.id,
        resourceType: updated.resourceType,
        resourceId: updated.resourceId,
        principalId: updated.principalId,
        relation: updated.relation,
        permissionMask: updated.permissionMask,
        status: updated.status,
        version: updated.version,
        auditChecksum: updated.auditChecksum,
        actorUserId,
        idempotentReplay: false,
      });

      return {
        policy: updated,
        idempotentReplay: false,
        signatureVerified: true,
        cloudEvent,
      };
    });
  }

  async deletePolicy(
    input: DeleteGranularRebacInput,
    actorUserId: string,
  ): Promise<GranularRebacDeleteResult> {
    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new GranularRebacError(
          404,
          "POLICY_NOT_FOUND",
          `Granular ReBAC policy "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      if (
        input.expectedVersion !== undefined &&
        existing.version !== input.expectedVersion
      ) {
        throw new GranularRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Version conflict on delete: expected version ${input.expectedVersion}, but current version is ${existing.version}.`,
          {
            details: {
              expectedVersion: input.expectedVersion,
              currentVersion: existing.version,
            },
          },
        );
      }

      const deleted = await this.repository.delete(
        input.teamId,
        input.id,
        input.expectedVersion,
      );
      if (!deleted) {
        throw new GranularRebacError(
          409,
          "OPTIMISTIC_LOCK_CONFLICT",
          `Concurrent modification detected while deleting policy "${input.id}".`,
        );
      }

      const cloudEvent = buildGranularRebacCloudEvent({
        action: "DELETED",
        teamId: deleted.teamId,
        policyId: deleted.id,
        resourceType: deleted.resourceType,
        resourceId: deleted.resourceId,
        principalId: deleted.principalId,
        relation: deleted.relation,
        permissionMask: deleted.permissionMask,
        status: deleted.status,
        version: deleted.version,
        auditChecksum: deleted.auditChecksum,
        actorUserId,
      });

      return {
        deleted: true,
        policy: deleted,
        cloudEvent,
      };
    });
  }
}
