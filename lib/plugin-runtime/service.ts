import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";
import { signAuditChecksum } from "./crypto";
import type { PluginRuntimeRepository } from "./repository";
import {
  createExtensionSchema,
  deleteExtensionSchema,
  updateExtensionSchema,
  validateCapabilityManifest,
  type CreateExtensionInput,
  type DeleteExtensionInput,
  type UpdateExtensionInput,
} from "./schema";
import {
  COLD_START_SLA_MS,
  EVENT_SOURCE,
  EVENT_TYPE,
  FEATURE_ID,
  PluginRuntimeError,
  type ExtensionDeleteResult,
  type ExtensionEventPayload,
  type ExtensionMutationResult,
  type ExtensionStatus,
  type InstalledExtensionRecord,
  type ListExtensionsFilter,
} from "./types";

export interface PluginRuntimeServiceOptions {
  repository: PluginRuntimeRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
}

export class PluginRuntimeService {
  private readonly repository: PluginRuntimeRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;

  constructor(options: PluginRuntimeServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
  }

  private assertResilience(teamId: string): void {
    const rateCheck = this.rateLimiter.consume(teamId, 1);
    if (!rateCheck.allowed) {
      throw new PluginRuntimeError(
        429,
        "RATE_LIMIT_EXCEEDED",
        `Rate limit exceeded for team ${teamId}. Retry in ${rateCheck.retryAfterSec}s.`,
        { retryAfterSec: rateCheck.retryAfterSec },
      );
    }

    if (this.circuitBreaker.isOpen(teamId)) {
      throw new PluginRuntimeError(
        503,
        "CIRCUIT_OPEN",
        `Plugin runtime circuit breaker is open for team ${teamId}.`,
      );
    }
  }

  private assertTenantMatch(
    record: InstalledExtensionRecord | null,
    teamId: string,
    id: string,
  ): InstalledExtensionRecord {
    if (!record || record.teamId !== teamId) {
      throw new PluginRuntimeError(
        404,
        "EXTENSION_NOT_FOUND",
        `Installed extension "${id}" was not found for team "${teamId}".`,
      );
    }
    return record;
  }

  private buildEvent(
    action: ExtensionEventPayload["action"],
    record: InstalledExtensionRecord,
    actorUserId: string,
  ): CloudEventEnvelope<ExtensionEventPayload> {
    const coldStartSlaBreached = record.coldStartMs >= COLD_START_SLA_MS;
    return createCloudEvent<ExtensionEventPayload>({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${record.teamId}/extensions/${record.id}`,
      data: {
        featureId: FEATURE_ID,
        action,
        extensionId: record.id,
        teamId: record.teamId,
        pluginKey: record.pluginKey,
        hookPoint: record.hookPoint,
        status: record.status,
        version: record.version,
        coldStartMs: record.coldStartMs,
        coldStartSlaBreached,
        auditChecksum: record.auditChecksum,
        actorUserId,
      },
    });
  }

  private evaluateColdStartStatus(
    requestedStatus: ExtensionStatus,
    coldStartMs: number,
  ): { status: ExtensionStatus; breached: boolean } {
    const breached = coldStartMs >= COLD_START_SLA_MS;
    if (breached && requestedStatus === "ENABLED") {
      return { status: "DEGRADED", breached: true };
    }
    return { status: requestedStatus, breached };
  }

  async listExtensions(
    filter: ListExtensionsFilter,
  ): Promise<InstalledExtensionRecord[]> {
    this.assertResilience(filter.teamId);
    try {
      const records = await this.repository.listByTeam(filter);
      this.circuitBreaker.recordSuccess(filter.teamId);
      return records;
    } catch (error) {
      this.circuitBreaker.recordFailure(filter.teamId);
      throw error;
    }
  }

  async getExtension(
    teamId: string,
    id: string,
  ): Promise<InstalledExtensionRecord> {
    this.assertResilience(teamId);
    try {
      const record = await this.repository.findById(teamId, id);
      const verified = this.assertTenantMatch(record, teamId, id);
      this.circuitBreaker.recordSuccess(teamId);
      return verified;
    } catch (error) {
      if (!(error instanceof PluginRuntimeError)) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw error;
    }
  }

  async installExtension(
    actorUserId: string,
    rawInput: CreateExtensionInput,
  ): Promise<ExtensionMutationResult> {
    const candidateTeamId =
      typeof rawInput?.teamId === "string" ? rawInput.teamId.trim() : "";
    if (candidateTeamId) {
      this.assertResilience(candidateTeamId);
    }

    if (Array.isArray(rawInput?.capabilities)) {
      const sandboxCheck = validateCapabilityManifest(rawInput.capabilities);
      if (!sandboxCheck.valid && sandboxCheck.denied.length > 0) {
        throw new PluginRuntimeError(
          400,
          "CAPABILITY_SANDBOX_VIOLATION",
          `Disallowed plugin capabilities requested: ${sandboxCheck.denied.join(", ")}.`,
          { details: { deniedCapabilities: sandboxCheck.denied } },
        );
      }
    }

    const parsed = createExtensionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PluginRuntimeError(
        400,
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => i.message).join(" "),
        { details: { issues: parsed.error.issues } },
      );
    }

    const input = parsed.data;
    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(input.teamId);
        return {
          record: existing,
          event: this.buildEvent("replayed", existing, actorUserId),
          idempotentReplay: true,
          coldStartSlaBreached: existing.coldStartMs >= COLD_START_SLA_MS,
        };
      }

      const { status, breached } = this.evaluateColdStartStatus(
        "ENABLED",
        input.coldStartMs,
      );

      const checksumPayload = {
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        pluginKey: input.pluginKey,
        hookPoint: input.hookPoint,
        capabilitiesJson: input.capabilities,
        coldStartMs: input.coldStartMs,
        status,
        version: 1,
        payloadJson: input.payload,
        createdByUserId: actorUserId,
      };
      const auditChecksum = signAuditChecksum(
        checksumPayload,
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        pluginKey: input.pluginKey,
        hookPoint: input.hookPoint,
        capabilitiesJson: input.capabilities,
        coldStartMs: input.coldStartMs,
        status,
        version: 1,
        auditChecksum,
        payloadJson: input.payload,
        createdByUserId: actorUserId,
      });

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        record: created,
        event: this.buildEvent("installed", created, actorUserId),
        idempotentReplay: false,
        coldStartSlaBreached: breached,
      };
    } catch (error) {
      if (!(error instanceof PluginRuntimeError)) {
        this.circuitBreaker.recordFailure(input.teamId);
      }
      throw error;
    }
  }

  async updateExtension(
    actorUserId: string,
    rawInput: UpdateExtensionInput,
  ): Promise<ExtensionMutationResult> {
    const candidateTeamId =
      typeof rawInput?.teamId === "string" ? rawInput.teamId.trim() : "";
    if (candidateTeamId) {
      this.assertResilience(candidateTeamId);
    }

    if (Array.isArray(rawInput?.capabilities)) {
      const sandboxCheck = validateCapabilityManifest(rawInput.capabilities);
      if (!sandboxCheck.valid && sandboxCheck.denied.length > 0) {
        throw new PluginRuntimeError(
          400,
          "CAPABILITY_SANDBOX_VIOLATION",
          `Disallowed plugin capabilities requested: ${sandboxCheck.denied.join(", ")}.`,
          { details: { deniedCapabilities: sandboxCheck.denied } },
        );
      }
    }

    const parsed = updateExtensionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PluginRuntimeError(
        400,
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => i.message).join(" "),
        { details: { issues: parsed.error.issues } },
      );
    }

    const input = parsed.data;
    try {
      const existing = this.assertTenantMatch(
        await this.repository.findById(input.teamId, input.id),
        input.teamId,
        input.id,
      );

      if (existing.version !== input.expectedVersion) {
        throw new PluginRuntimeError(
          409,
          "VERSION_CONFLICT",
          `Version conflict for extension "${input.id}": expected v${input.expectedVersion}, found v${existing.version}.`,
          {
            details: {
              expectedVersion: input.expectedVersion,
              actualVersion: existing.version,
            },
          },
        );
      }

      const nextHookPoint = input.hookPoint ?? existing.hookPoint;
      const nextCapabilities = input.capabilities ?? existing.capabilitiesJson;
      const nextColdStartMs = input.coldStartMs ?? existing.coldStartMs;
      const nextPayload = input.payload ?? existing.payloadJson;
      const requestedStatus = input.status ?? existing.status;
      const { status: nextStatus, breached } = this.evaluateColdStartStatus(
        requestedStatus,
        nextColdStartMs,
      );

      const nextVersion = existing.version + 1;
      const auditChecksum = signAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: existing.idempotencyKey,
          pluginKey: existing.pluginKey,
          hookPoint: nextHookPoint,
          capabilitiesJson: nextCapabilities,
          coldStartMs: nextColdStartMs,
          status: nextStatus,
          version: nextVersion,
          payloadJson: nextPayload,
          createdByUserId: existing.createdByUserId,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithOptimisticLock(
        input.teamId,
        input.id,
        input.expectedVersion,
        {
          hookPoint: nextHookPoint,
          capabilitiesJson: nextCapabilities,
          coldStartMs: nextColdStartMs,
          status: nextStatus,
          payloadJson: nextPayload,
          auditChecksum,
        },
      );

      if (!updated) {
        throw new PluginRuntimeError(
          409,
          "VERSION_CONFLICT",
          `Concurrent update conflict for extension "${input.id}" at version ${input.expectedVersion}.`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        record: updated,
        event: this.buildEvent("updated", updated, actorUserId),
        idempotentReplay: false,
        coldStartSlaBreached: breached,
      };
    } catch (error) {
      if (!(error instanceof PluginRuntimeError)) {
        this.circuitBreaker.recordFailure(input.teamId);
      }
      throw error;
    }
  }

  async deleteExtension(
    actorUserId: string,
    rawInput: DeleteExtensionInput,
  ): Promise<ExtensionDeleteResult> {
    const candidateTeamId =
      typeof rawInput?.teamId === "string" ? rawInput.teamId.trim() : "";
    if (candidateTeamId) {
      this.assertResilience(candidateTeamId);
    }

    const parsed = deleteExtensionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new PluginRuntimeError(
        400,
        "VALIDATION_ERROR",
        parsed.error.issues.map((i) => i.message).join(" "),
        { details: { issues: parsed.error.issues } },
      );
    }

    const input = parsed.data;
    try {
      const existing = this.assertTenantMatch(
        await this.repository.findById(input.teamId, input.id),
        input.teamId,
        input.id,
      );

      const deleted = await this.repository.delete(input.teamId, input.id);
      if (!deleted) {
        throw new PluginRuntimeError(
          404,
          "EXTENSION_NOT_FOUND",
          `Installed extension "${input.id}" was not found for team "${input.teamId}".`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        deleted: true,
        id: input.id,
        teamId: input.teamId,
        event: this.buildEvent("deleted", existing, actorUserId),
      };
    } catch (error) {
      if (!(error instanceof PluginRuntimeError)) {
        this.circuitBreaker.recordFailure(input.teamId);
      }
      throw error;
    }
  }
}
