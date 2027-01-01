import {
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  computeUsageEventHash,
  generateMirrorId,
  resolveCloudDeltaMirrorSecret,
} from "./crypto";
import { PrismaCloudDeltaMirrorRepository } from "./repository";
import {
  CloudDeltaMirrorError,
  type CloudDeltaMirrorJobRecord,
  type CloudDeltaMirrorRepository,
  type CloudDeltaMirrorUsageEventRecord,
  type CloudMirrorProvider,
  type CreateMirrorJobInput,
  type DeleteMirrorJobInput,
  type DeltaSyncResult,
  type DependencyEdge,
  type ListJobsResult,
  type MaterialChangeFlag,
  type PatchMirrorJobInput,
} from "./types";

const MAX_BACKOFF_MS = 3_600 * 1000;

const ALLOWED_READONLY_SCOPES: Record<CloudMirrorProvider, Set<string>> = {
  S3: new Set([
    "s3:GetObject",
    "s3:ListBucket",
    "s3:HeadObject",
    "s3:GetObjectVersion",
    "s3:GetBucketLocation",
  ]),
  GOOGLE_DRIVE: new Set([
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.metadata.readonly",
    "drive.readonly",
    "drive.metadata.readonly",
  ]),
  SHAREPOINT: new Set([
    "Files.Read",
    "Files.Read.All",
    "Sites.Read.All",
    "https://graph.microsoft.com/Files.Read",
    "https://graph.microsoft.com/Files.Read.All",
    "https://graph.microsoft.com/Sites.Read.All",
  ]),
};

const FORBIDDEN_SCOPE_PATTERNS: RegExp[] = [
  /\*/,
  /\badmin\b/i,
  /\bwrite\b/i,
  /\bdelete\b/i,
  /\bput\b/i,
  /\bfullcontrol\b/i,
  /\bfull_control\b/i,
  /\bmanage\b/i,
  /\ballowall\b/i,
  /^https:\/\/www\.googleapis\.com\/auth\/drive$/i,
  /^drive$/i,
];

export function validateOAuthScopes(
  provider: CloudMirrorProvider,
  scopes: string[],
): string[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new CloudDeltaMirrorError(
      400,
      "EMPTY_OAUTH_SCOPES",
      "At least one least-privilege read-only OAuth scope is required.",
    );
  }
  const allowlist = ALLOWED_READONLY_SCOPES[provider];
  const normalized: string[] = [];
  const seen = new Set<string>();

  for (const rawScope of scopes) {
    const scope = rawScope.trim();
    if (!scope) {
      throw new CloudDeltaMirrorError(
        400,
        "INVALID_OAUTH_SCOPE",
        "OAuth scope entries must be non-empty strings.",
      );
    }
    for (const pattern of FORBIDDEN_SCOPE_PATTERNS) {
      if (pattern.test(scope)) {
        throw new CloudDeltaMirrorError(
          403,
          "FORBIDDEN_OAUTH_SCOPE",
          `OAuth scope "${scope}" violates least-privilege read-only policy for ${provider}.`,
          { provider, scope },
        );
      }
    }
    if (!allowlist.has(scope)) {
      throw new CloudDeltaMirrorError(
        403,
        "FORBIDDEN_OAUTH_SCOPE",
        `OAuth scope "${scope}" is not in the approved read-only allowlist for ${provider}.`,
        { provider, scope },
      );
    }
    if (!seen.has(scope)) {
      seen.add(scope);
      normalized.push(scope);
    }
  }
  return normalized;
}

/**
 * 3-color DFS cycle detection for dependency DAG validation.
 * Throws 400 DEPENDENCY_CYCLE_DETECTED on self-loops or multi-node cycles.
 */
export function assertAcyclicDependencyGraph(edges: DependencyEdge[]): void {
  if (edges.length === 0) return;

  const adjacency = new Map<string, string[]>();
  const nodes = new Set<string>();

  for (const edge of edges) {
    const from = edge.from.trim();
    const to = edge.to.trim();
    if (!from || !to) {
      throw new CloudDeltaMirrorError(
        400,
        "INVALID_DEPENDENCY_EDGE",
        "Dependency graph edges must have non-empty 'from' and 'to' node IDs.",
      );
    }
    if (from === to) {
      throw new CloudDeltaMirrorError(
        400,
        "DEPENDENCY_CYCLE_DETECTED",
        `Self-loop cycle detected in dependency graph at node "${from}".`,
        { node: from },
      );
    }
    nodes.add(from);
    nodes.add(to);
    const list = adjacency.get(from) ?? [];
    list.push(to);
    adjacency.set(from, list);
  }

  // 0 = UNVISITED, 1 = VISITING, 2 = VISITED
  const state = new Map<string, number>();

  const dfs = (node: string): void => {
    state.set(node, 1);
    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        throw new CloudDeltaMirrorError(
          400,
          "DEPENDENCY_CYCLE_DETECTED",
          `Cycle detected in dependency graph involving "${node}" -> "${next}".`,
          { from: node, to: next },
        );
      }
      if (nextState === 0) {
        dfs(next);
      }
    }
    state.set(node, 2);
  };

  for (const node of nodes) {
    if ((state.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }
}

/**
 * Exponential backoff: nextRetryAt = now + min(2^retryCount * 1000ms, 3600s).
 */
export function computeExponentialBackoffDate(
  retryCount: number,
  nowMs = Date.now(),
): Date {
  const safeRetry = Math.max(0, Math.floor(retryCount));
  const delayMs = Math.min(2 ** safeRetry * 1000, MAX_BACKOFF_MS);
  return new Date(nowMs + delayMs);
}

export interface CloudDeltaMirrorServiceOptions {
  repository?: CloudDeltaMirrorRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
  resolveSecret?: () => string;
}

export class CloudDeltaMirrorService {
  private readonly repository: CloudDeltaMirrorRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly degradedTenants = new Set<string>();
  private readonly now: () => number;
  private readonly resolveSecret: () => string;

  constructor(options: CloudDeltaMirrorServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaCloudDeltaMirrorRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
    this.resolveSecret = options.resolveSecret ?? resolveCloudDeltaMirrorSecret;
  }

  private enforceRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new CloudDeltaMirrorError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team "${teamId}". Retry after ${decision.retryAfterSec}s.`,
        {
          retryAfterSec: decision.retryAfterSec,
          remaining: decision.remaining,
        },
      );
    }
  }

  private enforceCircuitBreaker(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      this.degradedTenants.add(teamId);
      throw new CloudDeltaMirrorError(
        503,
        "CIRCUIT_OPEN",
        `Cloud delta mirror circuit breaker is open (degraded mode) for team "${teamId}".`,
        { degraded: true },
      );
    }
  }

  public isTenantDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) ||
      this.circuitBreaker.isOpen(teamId, this.now())
    );
  }

  public recordTenantProviderFailure(teamId: string): boolean {
    const opened = this.circuitBreaker.recordFailure(teamId, this.now());
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    return opened;
  }

  public recordTenantProviderSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  private async recordUsageEvent(params: {
    teamId: string;
    jobId: string | null;
    actorId: string;
    eventType: string;
    units?: number;
    idempotencyKey?: string;
    metadataJson?: Record<string, unknown>;
  }): Promise<CloudDeltaMirrorUsageEventRecord> {
    const secret = this.resolveSecret();
    const idempotencyKey =
      params.idempotencyKey?.trim() ||
      `${params.eventType}:${generateMirrorId()}`;

    const existing = await this.repository.findUsageEventByIdempotencyKey(
      params.teamId,
      idempotencyKey,
    );
    if (existing) {
      return existing;
    }

    const units = params.units ?? 1;
    const metadataJson = params.metadataJson ?? {};
    const eventHash = computeUsageEventHash(
      {
        teamId: params.teamId,
        jobId: params.jobId,
        actorId: params.actorId,
        eventType: params.eventType,
        units,
        idempotencyKey,
        metadataJson,
      },
      secret,
    );

    return this.repository.appendUsageEvent({
      teamId: params.teamId,
      jobId: params.jobId,
      actorId: params.actorId,
      eventType: params.eventType,
      units,
      idempotencyKey,
      eventHash,
      metadataJson,
    });
  }

  async listJobs(teamId: string): Promise<ListJobsResult> {
    this.enforceRateLimit(teamId);
    const circuitOpen = this.circuitBreaker.isOpen(teamId, this.now());
    if (circuitOpen) {
      this.degradedTenants.add(teamId);
    }
    const [jobs, usageEvents] = await Promise.all([
      this.repository.listJobs(teamId),
      this.repository.listUsageEvents(teamId),
    ]);
    return {
      jobs,
      usageEvents,
      degraded: this.isTenantDegraded(teamId),
      circuitOpen,
    };
  }

  async getJob(
    teamId: string,
    jobId: string,
  ): Promise<CloudDeltaMirrorJobRecord> {
    this.enforceRateLimit(teamId);
    const job = await this.repository.findJobById(teamId, jobId);
    if (!job) {
      throw new CloudDeltaMirrorError(
        404,
        "JOB_NOT_FOUND",
        `Cloud delta mirror job "${jobId}" not found.`,
      );
    }
    return job;
  }

  async createJob(input: CreateMirrorJobInput): Promise<{
    job: CloudDeltaMirrorJobRecord;
    usageEvent: CloudDeltaMirrorUsageEventRecord;
    idempotentReplay: boolean;
  }> {
    this.enforceRateLimit(input.teamId);
    this.enforceCircuitBreaker(input.teamId);

    const validatedScopes = validateOAuthScopes(
      input.provider,
      input.oauthScopes,
    );
    const dependencyGraph = input.dependencyGraph ?? [];
    assertAcyclicDependencyGraph(dependencyGraph);

    // Fail-closed secret check before mutating state
    this.resolveSecret();

    if (input.idempotencyKey) {
      const existing = await this.repository.findJobByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        const usageEvent = await this.recordUsageEvent({
          teamId: input.teamId,
          jobId: existing.id,
          actorId: input.actorId,
          eventType: "JOB_CREATED",
          idempotencyKey: `job-create:${input.idempotencyKey}`,
          metadataJson: {
            provider: existing.provider,
            dataroomId: existing.dataroomId,
          },
        });
        return { job: existing, usageEvent, idempotentReplay: true };
      }
    }

    const job = await this.repository.createJob({
      teamId: input.teamId,
      dataroomId: input.dataroomId,
      provider: input.provider,
      sourceUri: input.sourceUri,
      oauthScopesJson: validatedScopes,
      status: "ACTIVE",
      lastChecksumHex: input.lastChecksumHex,
      retryCount: 0,
      nextRetryAt: null,
      materialChangesJson: [],
      dependencyGraphJson: dependencyGraph,
      idempotencyKey: input.idempotencyKey ?? null,
      version: 1,
    });

    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      jobId: job.id,
      actorId: input.actorId,
      eventType: "JOB_CREATED",
      idempotencyKey: input.idempotencyKey
        ? `job-create:${input.idempotencyKey}`
        : undefined,
      metadataJson: {
        provider: job.provider,
        dataroomId: job.dataroomId,
        checksumHex: job.lastChecksumHex,
      },
    });

    this.recordTenantProviderSuccess(input.teamId);
    return { job, usageEvent, idempotentReplay: false };
  }

  async patchJob(input: PatchMirrorJobInput): Promise<DeltaSyncResult> {
    this.enforceRateLimit(input.teamId);
    if (input.action !== "RECORD_FAILURE") {
      this.enforceCircuitBreaker(input.teamId);
    }

    const existing = await this.repository.findJobById(
      input.teamId,
      input.jobId,
    );
    if (!existing) {
      throw new CloudDeltaMirrorError(
        404,
        "JOB_NOT_FOUND",
        `Cloud delta mirror job "${input.jobId}" not found.`,
      );
    }
    if (existing.version !== input.expectedVersion) {
      throw new CloudDeltaMirrorError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict: expected version ${input.expectedVersion}, actual ${existing.version}.`,
        {
          expectedVersion: input.expectedVersion,
          actualVersion: existing.version,
        },
      );
    }

    // Fail-closed secret check before mutating state
    this.resolveSecret();

    let deltaDetected = false;
    let materialChangeFlag: MaterialChangeFlag | null = null;
    let nextScopes = existing.oauthScopesJson;
    let nextGraph = existing.dependencyGraphJson;
    let nextChecksum = existing.lastChecksumHex;
    let nextRetryCount = existing.retryCount;
    let nextRetryAt = existing.nextRetryAt;
    let nextStatus = existing.status;
    let nextMaterialChanges = existing.materialChangesJson;
    let eventType = "JOB_UPDATED";

    if (input.action === "DELTA_SYNC") {
      if (!input.nextChecksumHex) {
        throw new CloudDeltaMirrorError(
          400,
          "MISSING_CHECKSUM",
          "nextChecksumHex is required for DELTA_SYNC.",
        );
      }
      nextChecksum = input.nextChecksumHex;
      deltaDetected = nextChecksum !== existing.lastChecksumHex;
      if (deltaDetected) {
        materialChangeFlag = {
          flag: "R38",
          filePath: input.filePath ?? existing.sourceUri,
          previousChecksumHex: existing.lastChecksumHex,
          nextChecksumHex: nextChecksum,
          reason:
            input.materialChangeReason ??
            "SHA-256 delta detected between mirrored snapshots.",
          detectedAt: new Date(this.now()).toISOString(),
        };
        nextMaterialChanges = [
          ...existing.materialChangesJson,
          materialChangeFlag,
        ];
      }
      nextRetryCount = 0;
      nextRetryAt = null;
      nextStatus = "ACTIVE";
      eventType = deltaDetected
        ? "DELTA_SYNC_MATERIAL_CHANGE"
        : "DELTA_SYNC_NOOP";
    } else if (input.action === "RECORD_FAILURE") {
      nextRetryCount = existing.retryCount + 1;
      nextRetryAt = computeExponentialBackoffDate(nextRetryCount, this.now());
      const opened = this.recordTenantProviderFailure(input.teamId);
      nextStatus = opened ? "DEGRADED" : "BACKOFF";
      eventType = opened ? "SYNC_CIRCUIT_OPENED" : "SYNC_FAILURE_BACKOFF";
    } else if (input.action === "RESET_RETRY") {
      nextRetryCount = 0;
      nextRetryAt = null;
      nextStatus = "ACTIVE";
      this.recordTenantProviderSuccess(input.teamId);
      eventType = "RETRY_RESET";
    } else if (input.action === "UPDATE_CONFIG") {
      if (input.oauthScopes !== undefined) {
        nextScopes = validateOAuthScopes(existing.provider, input.oauthScopes);
      }
      if (input.dependencyGraph !== undefined) {
        assertAcyclicDependencyGraph(input.dependencyGraph);
        nextGraph = input.dependencyGraph;
      }
      if (input.status !== undefined) {
        nextStatus = input.status;
      }
      eventType = "JOB_CONFIG_UPDATED";
    }

    const updated = await this.repository.updateJobWithVersion(
      input.teamId,
      input.jobId,
      input.expectedVersion,
      {
        oauthScopesJson: nextScopes,
        dependencyGraphJson: nextGraph,
        lastChecksumHex: nextChecksum,
        retryCount: nextRetryCount,
        nextRetryAt,
        status: nextStatus,
        materialChangesJson: nextMaterialChanges,
        version: existing.version + 1,
      },
    );

    if (!updated) {
      throw new CloudDeltaMirrorError(
        409,
        "VERSION_CONFLICT",
        `Optimistic lock conflict while updating job "${input.jobId}".`,
      );
    }

    if (input.action === "DELTA_SYNC") {
      this.recordTenantProviderSuccess(input.teamId);
    }

    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      jobId: updated.id,
      actorId: input.actorId,
      eventType,
      idempotencyKey: input.idempotencyKey
        ? `job-patch:${input.idempotencyKey}`
        : undefined,
      metadataJson: {
        action: input.action,
        deltaDetected,
        retryCount: updated.retryCount,
        nextRetryAt: updated.nextRetryAt?.toISOString() ?? null,
        flag: materialChangeFlag?.flag ?? null,
        failureReason: input.failureReason ?? null,
      },
    });

    return {
      job: updated,
      deltaDetected,
      materialChangeFlag,
      usageEvent,
      degraded: this.isTenantDegraded(input.teamId),
    };
  }

  async deleteJob(input: DeleteMirrorJobInput): Promise<{
    deleted: boolean;
    jobId: string;
    usageEvent: CloudDeltaMirrorUsageEventRecord;
  }> {
    this.enforceRateLimit(input.teamId);
    // Fail-closed secret check
    this.resolveSecret();

    const deleted = await this.repository.deleteJobCascade(
      input.teamId,
      input.jobId,
    );
    if (!deleted) {
      throw new CloudDeltaMirrorError(
        404,
        "JOB_NOT_FOUND",
        `Cloud delta mirror job "${input.jobId}" not found or already deleted.`,
      );
    }

    // Record immutable tombstone audit event with jobId: null (cascaded job rows are gone)
    const usageEvent = await this.recordUsageEvent({
      teamId: input.teamId,
      jobId: null,
      actorId: input.actorId,
      eventType: "JOB_DELETED_CASCADE",
      idempotencyKey: input.idempotencyKey
        ? `job-delete:${input.idempotencyKey}`
        : undefined,
      metadataJson: {
        deletedJobId: input.jobId,
      },
    });

    return { deleted: true, jobId: input.jobId, usageEvent };
  }
}

let defaultServiceInstance: CloudDeltaMirrorService | null = null;

export function getDefaultCloudDeltaMirrorService(): CloudDeltaMirrorService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new CloudDeltaMirrorService();
  }
  return defaultServiceInstance;
}
