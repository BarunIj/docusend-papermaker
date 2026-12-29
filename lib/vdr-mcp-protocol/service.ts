import { randomUUID } from "node:crypto";
import {
  detectPromptInjection,
  sha256Hex,
  signMcpAttestation,
  verifyMcpAttestation,
  wrapUntrustedDocumentExcerpt,
} from "./crypto";
import { PrismaVdrMcpRepository, type VdrMcpRepository } from "./repository";
import {
  VDR_MCP_FEATURE_ID,
  VdrMcpError,
  type CreateMcpSessionInput,
  type McpSessionStatus,
  type PatchMcpSessionInput,
  type VdrMcpSessionRecord,
} from "./types";

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export interface VdrMcpServiceOptions {
  repository?: VdrMcpRepository;
  explicitSecret?: string;
  rateLimitCapacity?: number;
  rateLimitRefillPerSec?: number;
  circuitFailureThreshold?: number;
  circuitWindowMs?: number;
  now?: () => number;
}

export class VdrMcpService {
  private readonly repository: VdrMcpRepository;
  private readonly explicitSecret?: string;
  private readonly rateLimitCapacity: number;
  private readonly rateLimitRefillPerSec: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitWindowMs: number;
  private readonly now: () => number;

  private readonly buckets = new Map<string, BucketState>();
  private readonly failures = new Map<string, number[]>();
  private readonly degradedTenants = new Set<string>();

  constructor(options: VdrMcpServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaVdrMcpRepository();
    this.explicitSecret = options.explicitSecret;
    this.rateLimitCapacity = options.rateLimitCapacity ?? 30;
    this.rateLimitRefillPerSec = options.rateLimitRefillPerSec ?? 1;
    this.circuitFailureThreshold = options.circuitFailureThreshold ?? 5;
    this.circuitWindowMs = options.circuitWindowMs ?? 30_000;
    this.now = options.now ?? (() => Date.now());
  }

  isDegraded(teamId: string): boolean {
    const cutoff = this.now() - this.circuitWindowMs;
    const recent = (this.failures.get(teamId) ?? []).filter((t) => t >= cutoff);
    this.failures.set(teamId, recent);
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
    const recent = (this.failures.get(teamId) ?? []).filter((t) => t >= cutoff);
    recent.push(nowMs);
    this.failures.set(teamId, recent);
    if (recent.length >= this.circuitFailureThreshold) {
      this.degradedTenants.add(teamId);
    }
  }

  private assertGuards(teamId: string): void {
    if (this.isDegraded(teamId)) {
      throw new VdrMcpError(
        "CIRCUIT_BREAKER_OPEN",
        "VDR MCP service is temporarily degraded for this tenant.",
        503,
        { teamId, degraded: true },
      );
    }
    const nowMs = this.now();
    const bucket = this.buckets.get(teamId) ?? {
      tokens: this.rateLimitCapacity,
      lastRefillMs: nowMs,
    };
    const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.rateLimitCapacity,
      bucket.tokens + elapsedSec * this.rateLimitRefillPerSec,
    );
    if (refilled < 1) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: nowMs });
      throw new VdrMcpError(
        "RATE_LIMITED",
        "Per-tenant VDR MCP rate limit exceeded.",
        429,
        { teamId },
      );
    }
    this.buckets.set(teamId, { tokens: refilled - 1, lastRefillMs: nowMs });
  }

  async listSessions(params: {
    teamId: string;
    status?: McpSessionStatus;
    dataroomId?: string;
    limit: number;
  }): Promise<{
    sessions: VdrMcpSessionRecord[];
    degraded: boolean;
    featureId: string;
  }> {
    this.assertGuards(params.teamId);
    const sessions = await this.repository.list(params);
    return {
      sessions,
      degraded: this.degradedTenants.has(params.teamId),
      featureId: VDR_MCP_FEATURE_ID,
    };
  }

  async createSession(params: {
    teamId: string;
    actorId: string;
    input: CreateMcpSessionInput;
    idempotencyKey?: string;
  }): Promise<{
    session: VdrMcpSessionRecord;
    deduplicated: boolean;
    cloudEvent: Record<string, unknown>;
  }> {
    this.assertGuards(params.teamId);
    const effectiveIdem =
      params.idempotencyKey ?? params.input.idempotencyKey ?? null;
    if (effectiveIdem) {
      const existing = await this.repository.findByIdempotencyKey(
        params.teamId,
        effectiveIdem,
      );
      if (existing) {
        return {
          session: existing,
          deduplicated: true,
          cloudEvent: this.buildCloudEvent(
            "vdr.mcp.session.replayed",
            existing,
          ),
        };
      }
    }

    const sessionId = randomUUID();
    const attestationSigHex = signMcpAttestation({
      teamId: params.teamId,
      sessionId,
      dataroomId: params.input.dataroomId,
      oauthScope: params.input.oauthScope,
      rebacSubject: params.input.rebacSubject,
      allowedTools: params.input.allowedTools,
      version: 1,
      explicitSecret: this.explicitSecret,
    });

    const created = await this.repository.create({
      id: sessionId,
      teamId: params.teamId,
      dataroomId: params.input.dataroomId,
      agentName: params.input.agentName,
      oauthScope: params.input.oauthScope,
      rebacSubject: params.input.rebacSubject,
      status: "ACTIVE",
      allowedToolsJson: params.input.allowedTools,
      sandboxPolicyJson: {
        strictPromptSandbox: params.input.strictPromptSandbox,
        untrustedBoundaryWrapping: true,
      },
      attestationSigHex,
      lastToolCallAt: null,
      idempotencyKey: effectiveIdem,
      version: 1,
      deletedAt: null,
    });

    const usageIdem = `mcp.create:${sessionId}:${effectiveIdem ?? "auto"}`;
    await this.repository.appendUsageEvent({
      teamId: params.teamId,
      sessionId: created.id,
      actorId: params.actorId,
      eventType: "MCP_SESSION_CREATED",
      units: 1,
      idempotencyKey: usageIdem,
      eventHash: sha256Hex(
        `${params.teamId}|${created.id}|${usageIdem}|${attestationSigHex}`,
      ),
      metadataJson: {
        agentName: created.agentName,
        allowedTools: created.allowedToolsJson,
      },
    });

    return {
      session: created,
      deduplicated: false,
      cloudEvent: this.buildCloudEvent("vdr.mcp.session.created", created),
    };
  }

  async mutateSession(params: {
    teamId: string;
    actorId: string;
    input: PatchMcpSessionInput;
  }): Promise<{
    session: VdrMcpSessionRecord;
    sandboxedResult?: {
      toolName: string;
      boundaryId: string;
      wrappedContent: string;
      contentDigestHex: string;
    };
    cloudEvent: Record<string, unknown>;
  }> {
    this.assertGuards(params.teamId);
    const existing = await this.repository.findById(
      params.teamId,
      params.input.id,
    );
    if (!existing) {
      throw new VdrMcpError("NOT_FOUND", "VDR MCP session not found.", 404);
    }

    if (params.input.action === "INVOKE_TOOL") {
      if (existing.status !== "ACTIVE") {
        throw new VdrMcpError(
          "SESSION_NOT_ACTIVE",
          `Cannot invoke MCP tool on session with status ${existing.status}.`,
          403,
        );
      }
      const sigOk = verifyMcpAttestation({
        teamId: existing.teamId,
        sessionId: existing.id,
        dataroomId: existing.dataroomId,
        oauthScope: existing.oauthScope,
        rebacSubject: existing.rebacSubject,
        allowedTools: existing.allowedToolsJson,
        version: existing.version,
        signatureHex: existing.attestationSigHex,
        explicitSecret: this.explicitSecret,
      });
      if (!sigOk) {
        throw new VdrMcpError(
          "ATTESTATION_INVALID",
          "MCP session HMAC attestation failed verification.",
          403,
        );
      }
      if (
        !params.input.toolName ||
        !existing.allowedToolsJson.includes(params.input.toolName)
      ) {
        throw new VdrMcpError(
          "TOOL_NOT_AUTHORIZED",
          `Tool "${params.input.toolName ?? ""}" is not authorized in this ReBAC MCP grant.`,
          403,
        );
      }

      const excerpt = params.input.documentExcerpt ?? "";
      const injectionHits = detectPromptInjection(excerpt);
      if (injectionHits.length > 0) {
        throw new VdrMcpError(
          "PROMPT_INJECTION_BLOCKED",
          "Untrusted document content triggered prompt-injection sandbox guard.",
          422,
          { matchedPatterns: injectionHits.length },
        );
      }

      const wrapped = wrapUntrustedDocumentExcerpt({
        teamId: existing.teamId,
        sessionId: existing.id,
        excerpt,
        explicitSecret: this.explicitSecret,
      });

      const nextVersion = existing.version + 1;
      const nextSig = signMcpAttestation({
        teamId: existing.teamId,
        sessionId: existing.id,
        dataroomId: existing.dataroomId,
        oauthScope: existing.oauthScope,
        rebacSubject: existing.rebacSubject,
        allowedTools: existing.allowedToolsJson,
        version: nextVersion,
        explicitSecret: this.explicitSecret,
      });

      const updated = await this.repository.updateWithOptimisticLock({
        teamId: params.teamId,
        id: existing.id,
        expectedVersion: params.input.expectedVersion,
        patch: {
          lastToolCallAt: new Date(this.now()).toISOString(),
          attestationSigHex: nextSig,
        },
      });
      if (!updated) {
        throw new VdrMcpError(
          "VERSION_CONFLICT",
          "Optimistic lock version mismatch.",
          409,
        );
      }

      const callIdem = `mcp.tool:${existing.id}:v${updated.version}`;
      await this.repository.appendUsageEvent({
        teamId: params.teamId,
        sessionId: updated.id,
        actorId: params.actorId,
        eventType: "MCP_TOOL_INVOKED",
        units: 1,
        idempotencyKey: callIdem,
        eventHash: sha256Hex(
          `${params.teamId}|${updated.id}|${callIdem}|${wrapped.contentDigestHex}`,
        ),
        metadataJson: {
          toolName: params.input.toolName,
          boundaryId: wrapped.boundaryId,
        },
      });

      return {
        session: updated,
        sandboxedResult: {
          toolName: params.input.toolName,
          ...wrapped,
        },
        cloudEvent: this.buildCloudEvent("vdr.mcp.tool.invoked", updated),
      };
    }

    if (params.input.action === "REVOKE_SESSION") {
      const nextVersion = existing.version + 1;
      const nextSig = signMcpAttestation({
        teamId: existing.teamId,
        sessionId: existing.id,
        dataroomId: existing.dataroomId,
        oauthScope: existing.oauthScope,
        rebacSubject: existing.rebacSubject,
        allowedTools: existing.allowedToolsJson,
        version: nextVersion,
        explicitSecret: this.explicitSecret,
      });
      const updated = await this.repository.updateWithOptimisticLock({
        teamId: params.teamId,
        id: existing.id,
        expectedVersion: params.input.expectedVersion,
        patch: { status: "REVOKED", attestationSigHex: nextSig },
      });
      if (!updated) {
        throw new VdrMcpError(
          "VERSION_CONFLICT",
          "Optimistic lock version mismatch.",
          409,
        );
      }
      return {
        session: updated,
        cloudEvent: this.buildCloudEvent("vdr.mcp.session.revoked", updated),
      };
    }

    // UPDATE_TOOLS
    if (!params.input.allowedTools || params.input.allowedTools.length === 0) {
      throw new VdrMcpError(
        "INVALID_TOOLS",
        "allowedTools is required for UPDATE_TOOLS.",
        400,
      );
    }
    const nextVersion = existing.version + 1;
    const nextSig = signMcpAttestation({
      teamId: existing.teamId,
      sessionId: existing.id,
      dataroomId: existing.dataroomId,
      oauthScope: existing.oauthScope,
      rebacSubject: existing.rebacSubject,
      allowedTools: params.input.allowedTools,
      version: nextVersion,
      explicitSecret: this.explicitSecret,
    });
    const updated = await this.repository.updateWithOptimisticLock({
      teamId: params.teamId,
      id: existing.id,
      expectedVersion: params.input.expectedVersion,
      patch: {
        allowedToolsJson: params.input.allowedTools,
        attestationSigHex: nextSig,
      },
    });
    if (!updated) {
      throw new VdrMcpError(
        "VERSION_CONFLICT",
        "Optimistic lock version mismatch.",
        409,
      );
    }
    return {
      session: updated,
      cloudEvent: this.buildCloudEvent("vdr.mcp.tools.updated", updated),
    };
  }

  async deleteSession(params: {
    teamId: string;
    id: string;
  }): Promise<{ deleted: boolean; id: string }> {
    this.assertGuards(params.teamId);
    const deleted = await this.repository.deleteCascade(
      params.teamId,
      params.id,
    );
    if (!deleted) {
      throw new VdrMcpError("NOT_FOUND", "VDR MCP session not found.", 404);
    }
    return { deleted: true, id: params.id };
  }

  private buildCloudEvent(
    type: string,
    session: VdrMcpSessionRecord,
  ): Record<string, unknown> {
    return {
      specversion: "1.0",
      id: randomUUID(),
      source: `/docusend/teams/${session.teamId}/vdr-mcp-protocol`,
      type,
      time: new Date(this.now()).toISOString(),
      subject: session.id,
      data: {
        sessionId: session.id,
        dataroomId: session.dataroomId,
        status: session.status,
        version: session.version,
      },
    };
  }
}
