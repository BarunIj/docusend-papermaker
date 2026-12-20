import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import { computeAuditChecksum, verifyCapabilityToken } from "./crypto";
import {
  PrismaMcpGatewayRepository,
  type McpGatewayRepository,
} from "./repository";
import {
  createMcpInvocationSchema,
  deleteMcpInvocationSchema,
  listMcpInvocationsQuerySchema,
  MCP_TOOL_SCHEMA_REGISTRY,
  resolveNextApprovalStatus,
  transitionMcpApprovalSchema,
  validateToolArguments,
} from "./schema";
import {
  McpGatewayError,
  type CreateMcpInvocationInput,
  type DeleteMcpInvocationInput,
  type ListMcpInvocationsFilter,
  type McpDeleteResult,
  type McpGatewayCloudEvent,
  type McpGatewayEventData,
  type McpInvocationPayload,
  type McpOperationResult,
  type McpToolInvocationRecord,
  type McpToolSchemaDescriptor,
  type TransitionMcpApprovalInput,
} from "./types";

export const MCP_CLOUDEVENT_TYPE =
  "com.signet.r35.typed_mcp_server_tool_schema_contract.v1";
export const MCP_CLOUDEVENT_SOURCE = "/api/v2/docusend_papermaker/mcp-gateway";

export interface McpGatewayServiceOptions {
  repository?: McpGatewayRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  now?: () => number;
}

export class McpGatewayService {
  private readonly repository: McpGatewayRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly now: () => number;

  constructor(options: McpGatewayServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaMcpGatewayRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.now = options.now ?? (() => Date.now());
  }

  listToolSchemas(): ReadonlyArray<McpToolSchemaDescriptor> {
    return MCP_TOOL_SCHEMA_REGISTRY;
  }

  private assertResilienceGuards(teamId: string): void {
    const nowMs = this.now();
    if (this.circuitBreaker.isOpen(teamId, nowMs)) {
      throw new McpGatewayError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "MCP gateway is temporarily unavailable for this team due to elevated failures.",
      );
    }
    const rate = this.rateLimiter.consume(teamId, 1, nowMs);
    if (!rate.allowed) {
      throw new McpGatewayError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Per-tenant MCP gateway rate limit exceeded.",
        {
          retryAfterSec: rate.retryAfterSec,
          details: {
            remaining: rate.remaining,
            retryAfterSec: rate.retryAfterSec,
          },
        },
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
      if (!(error instanceof McpGatewayError) || error.httpStatus >= 500) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw error;
    }
  }

  private buildCloudEvent(data: McpGatewayEventData): McpGatewayCloudEvent {
    return createCloudEvent<McpGatewayEventData>({
      type: MCP_CLOUDEVENT_TYPE,
      source: MCP_CLOUDEVENT_SOURCE,
      subject: `team/${data.teamId}/invocation/${data.invocationId}`,
      data,
    });
  }

  async listInvocations(
    teamId: string,
    filter?: ListMcpInvocationsFilter,
  ): Promise<McpToolInvocationRecord[]> {
    const parsed = listMcpInvocationsQuerySchema.parse({
      teamId,
      status: filter?.status,
      toolName: filter?.toolName,
      limit: filter?.limit ?? 50,
    });
    this.assertResilienceGuards(parsed.teamId);
    return this.runWithCircuitBreaker(parsed.teamId, () =>
      this.repository.listByTeam(parsed.teamId, {
        status: parsed.status,
        toolName: parsed.toolName,
        limit: parsed.limit,
      }),
    );
  }

  async createInvocation(
    rawInput: CreateMcpInvocationInput,
    actorUserId: string,
  ): Promise<McpOperationResult> {
    const input = createMcpInvocationSchema.parse(rawInput);
    const validatedArgs = validateToolArguments(input.toolName, input.args);

    this.assertResilienceGuards(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findByIdempotencyKey(input.teamId, input.idempotencyKey),
    );
    if (existing) {
      const replayEvent = this.buildCloudEvent({
        action: "INVOCATION_REPLAYED",
        invocationId: existing.id,
        teamId: existing.teamId,
        toolName: existing.toolName,
        approvalStatus: existing.approvalStatus,
        status: existing.status,
        version: existing.version,
        actorUserId,
        auditChecksum: existing.auditChecksum,
      });
      return {
        invocation: existing,
        idempotentReplay: true,
        event: replayEvent,
      };
    }

    const tokenCheck = verifyCapabilityToken(
      input.capabilityToken,
      input.teamId,
      input.toolName,
      this.now(),
    );
    if (!tokenCheck.valid || !tokenCheck.claims) {
      throw new McpGatewayError(
        403,
        "INVALID_CAPABILITY_TOKEN",
        tokenCheck.reason ?? "Capability token verification failed.",
      );
    }

    const payloadJson: McpInvocationPayload = {
      args: validatedArgs,
      reason: input.reason,
      capabilitySubject: tokenCheck.claims.sub,
      capabilityScopes: tokenCheck.claims.scopes,
      capabilityJti: tokenCheck.claims.jti,
    };

    const auditChecksum = computeAuditChecksum({
      teamId: input.teamId,
      idempotencyKey: input.idempotencyKey,
      toolName: input.toolName,
      capabilityTokenHash: tokenCheck.tokenHash,
      approvalStatus: "PENDING_APPROVAL",
      status: "PENDING_APPROVAL",
      version: 1,
      payloadJson: payloadJson as unknown as Record<string, unknown>,
    });

    const created = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        toolName: input.toolName,
        capabilityTokenHash: tokenCheck.tokenHash,
        approvalStatus: "PENDING_APPROVAL",
        status: "PENDING_APPROVAL",
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      }),
    );

    const event = this.buildCloudEvent({
      action: "INVOCATION_CREATED",
      invocationId: created.id,
      teamId: created.teamId,
      toolName: created.toolName,
      approvalStatus: created.approvalStatus,
      status: created.status,
      version: created.version,
      actorUserId,
      auditChecksum: created.auditChecksum,
    });

    return {
      invocation: created,
      idempotentReplay: false,
      event,
    };
  }

  async transitionApproval(
    rawInput: TransitionMcpApprovalInput,
    actorUserId: string,
  ): Promise<McpOperationResult> {
    const input = transitionMcpApprovalSchema.parse(rawInput);
    this.assertResilienceGuards(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing) {
      throw new McpGatewayError(
        404,
        "INVOCATION_NOT_FOUND",
        `MCP invocation "${input.id}" not found for team "${input.teamId}".`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new McpGatewayError(
        409,
        "OPTIMISTIC_LOCK_CONFLICT",
        `Version conflict: expected ${input.expectedVersion}, found ${existing.version}.`,
        {
          details: {
            expectedVersion: input.expectedVersion,
            currentVersion: existing.version,
          },
        },
      );
    }

    const nextStatus = resolveNextApprovalStatus(
      existing.approvalStatus,
      input.action,
    );
    if (!nextStatus) {
      throw new McpGatewayError(
        409,
        "INVALID_APPROVAL_TRANSITION",
        `Cannot apply action "${input.action}" when invocation status is "${existing.approvalStatus}".`,
        {
          details: {
            currentStatus: existing.approvalStatus,
            requestedAction: input.action,
          },
        },
      );
    }

    const nowIso = new Date(this.now()).toISOString();
    const updatedPayload: McpInvocationPayload = {
      ...existing.payloadJson,
    };

    if (input.action === "APPROVE" || input.action === "REJECT") {
      updatedPayload.reviewerUserId = actorUserId;
      updatedPayload.reviewerNote = input.reviewerNote;
      updatedPayload.reviewedAt = nowIso;
    } else if (input.action === "EXECUTE") {
      updatedPayload.executedByUserId = actorUserId;
      updatedPayload.executedAt = nowIso;
      updatedPayload.executionResult = {
        ok: true,
        toolName: existing.toolName,
        executedAt: nowIso,
        argsValidated: true,
      };
    }

    const nextVersion = existing.version + 1;
    const auditChecksum = computeAuditChecksum({
      teamId: existing.teamId,
      idempotencyKey: existing.idempotencyKey,
      toolName: existing.toolName,
      capabilityTokenHash: existing.capabilityTokenHash,
      approvalStatus: nextStatus,
      status: nextStatus,
      version: nextVersion,
      payloadJson: updatedPayload as unknown as Record<string, unknown>,
    });

    const updated = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.updateWithOptimisticLock({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        approvalStatus: nextStatus,
        status: nextStatus,
        auditChecksum,
        payloadJson: updatedPayload,
      }),
    );

    const actionMap: Record<
      "APPROVE" | "REJECT" | "EXECUTE",
      McpGatewayEventData["action"]
    > = {
      APPROVE: "INVOCATION_APPROVED",
      REJECT: "INVOCATION_REJECTED",
      EXECUTE: "INVOCATION_EXECUTED",
    };

    const event = this.buildCloudEvent({
      action: actionMap[input.action],
      invocationId: updated.id,
      teamId: updated.teamId,
      toolName: updated.toolName,
      approvalStatus: updated.approvalStatus,
      status: updated.status,
      version: updated.version,
      actorUserId,
      auditChecksum: updated.auditChecksum,
    });

    return {
      invocation: updated,
      idempotentReplay: false,
      event,
    };
  }

  async deleteInvocation(
    rawInput: DeleteMcpInvocationInput,
    actorUserId: string,
  ): Promise<McpDeleteResult> {
    const input = deleteMcpInvocationSchema.parse(rawInput);
    this.assertResilienceGuards(input.teamId);

    const existing = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.findById(input.teamId, input.id),
    );
    if (!existing) {
      throw new McpGatewayError(
        404,
        "INVOCATION_NOT_FOUND",
        `MCP invocation "${input.id}" not found for team "${input.teamId}".`,
      );
    }

    const deleted = await this.runWithCircuitBreaker(input.teamId, () =>
      this.repository.deleteById(input.teamId, input.id, input.expectedVersion),
    );
    if (!deleted) {
      throw new McpGatewayError(
        404,
        "INVOCATION_NOT_FOUND",
        `MCP invocation "${input.id}" not found for team "${input.teamId}".`,
      );
    }

    const event = this.buildCloudEvent({
      action: "INVOCATION_DELETED",
      invocationId: existing.id,
      teamId: existing.teamId,
      toolName: existing.toolName,
      approvalStatus: existing.approvalStatus,
      status: existing.status,
      version: existing.version,
      actorUserId,
      auditChecksum: existing.auditChecksum,
    });

    return {
      deletedId: existing.id,
      teamId: existing.teamId,
      event,
    };
  }

  recordDependencyFailure(teamId: string): boolean {
    return this.circuitBreaker.recordFailure(teamId, this.now());
  }

  resetResilience(teamId?: string): void {
    this.circuitBreaker.reset(teamId);
    this.rateLimiter.reset(teamId);
  }
}

let defaultServiceSingleton: McpGatewayService | null = null;

export function getDefaultMcpGatewayService(): McpGatewayService {
  if (!defaultServiceSingleton) {
    defaultServiceSingleton = new McpGatewayService();
  }
  return defaultServiceSingleton;
}
