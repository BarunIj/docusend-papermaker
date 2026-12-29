import { randomUUID } from "node:crypto";
import {
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import {
  buildNdaUnlockCloudEvent,
  computeEventHash,
  generateAclGrantToken,
  getNdaRoomUnlockSigningSecret,
  issueComplianceCertificate,
  sha256Hex,
} from "./crypto";
import { PrismaNdaRoomUnlockRepository } from "./repository";
import {
  NdaRoomUnlockError,
  type CreateGateServiceInput,
  type GateMutationResult,
  type GateStatus,
  type NdaRoomUnlockGateRecord,
  type NdaRoomUnlockRepository,
  type NdaRoomUnlockUsageEventRecord,
  type RedlineFinding,
  type ServiceHealthStatus,
  type SignerEntry,
  type SignGateServiceInput,
  type UpdateGateServiceInput,
} from "./types";

export interface NdaRoomUnlockServiceOptions {
  repository: NdaRoomUnlockRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  secretResolver?: () => string;
}

export class NdaRoomUnlockService {
  private readonly repository: NdaRoomUnlockRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly secretResolver: () => string;
  private readonly degradedTenants = new Set<string>();

  constructor(options: NdaRoomUnlockServiceOptions) {
    this.repository = options.repository;
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.secretResolver =
      options.secretResolver ?? getNdaRoomUnlockSigningSecret;
  }

  private enforceGuards(teamId: string): void {
    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new NdaRoomUnlockError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team ${teamId}. Retry after ${rate.retryAfterSec}s.`,
      );
    }
    if (this.circuitBreaker.isOpen(teamId)) {
      this.degradedTenants.add(teamId);
      throw new NdaRoomUnlockError(
        503,
        "CIRCUIT_OPEN",
        `NDA room unlock service is temporarily unavailable for team ${teamId} (circuit breaker open).`,
      );
    }
  }

  private handleUpstreamFailure(teamId: string, err: unknown): never {
    if (err instanceof NdaRoomUnlockError || err instanceof EnvConfigError) {
      throw err;
    }
    const opened = this.circuitBreaker.recordFailure(teamId);
    if (opened) {
      this.degradedTenants.add(teamId);
    }
    throw new NdaRoomUnlockError(
      503,
      "UPSTREAM_FAILURE",
      err instanceof Error ? err.message : "Upstream storage failure.",
    );
  }

  private markSuccess(teamId: string): void {
    this.circuitBreaker.recordSuccess(teamId);
    this.degradedTenants.delete(teamId);
  }

  isDegraded(teamId: string): boolean {
    return (
      this.degradedTenants.has(teamId) || this.circuitBreaker.isOpen(teamId)
    );
  }

  async getHealthStatus(teamId: string): Promise<ServiceHealthStatus> {
    const gates = await this.repository.listGates(teamId);
    const circuitOpen = this.circuitBreaker.isOpen(teamId);
    return {
      teamId,
      degraded: this.degradedTenants.has(teamId) || circuitOpen,
      circuitOpen,
      gateCount: gates.length,
    };
  }

  async listGates(
    teamId: string,
    filters?: { dataroomId?: string; status?: GateStatus },
  ): Promise<{ gates: NdaRoomUnlockGateRecord[]; degraded: boolean }> {
    this.enforceGuards(teamId);
    try {
      const gates = await this.repository.listGates(teamId, filters);
      this.markSuccess(teamId);
      return { gates, degraded: false };
    } catch (err) {
      this.handleUpstreamFailure(teamId, err);
    }
  }

  async getGate(
    teamId: string,
    gateId: string,
  ): Promise<NdaRoomUnlockGateRecord> {
    this.enforceGuards(teamId);
    try {
      const gate = await this.repository.findGateById(teamId, gateId);
      this.markSuccess(teamId);
      if (!gate) {
        throw new NdaRoomUnlockError(
          404,
          "GATE_NOT_FOUND",
          `NDA room unlock gate "${gateId}" was not found.`,
        );
      }
      return gate;
    } catch (err) {
      this.handleUpstreamFailure(teamId, err);
    }
  }

  async listUsageEvents(
    teamId: string,
    gateId?: string,
  ): Promise<NdaRoomUnlockUsageEventRecord[]> {
    this.enforceGuards(teamId);
    try {
      const events = await this.repository.listUsageEvents(teamId, gateId);
      this.markSuccess(teamId);
      return events;
    } catch (err) {
      this.handleUpstreamFailure(teamId, err);
    }
  }

  async createGate(input: CreateGateServiceInput): Promise<GateMutationResult> {
    this.enforceGuards(input.teamId);

    if (input.requiredQuorum < 1) {
      throw new NdaRoomUnlockError(
        400,
        "INVALID_QUORUM",
        "requiredQuorum must be at least 1.",
      );
    }

    // Fail-closed signing secret validation before mutating state
    this.secretResolver();

    try {
      if (input.idempotencyKey) {
        const existing = await this.repository.findGateByIdempotencyKey(
          input.teamId,
          input.idempotencyKey,
        );
        if (existing) {
          this.markSuccess(input.teamId);
          return {
            gate: existing,
            deduplicated: true,
            degraded: this.isDegraded(input.teamId),
          };
        }
      }

      const nowIso = new Date().toISOString();
      const redlineFindings: RedlineFinding[] = (
        input.redlineFindings ?? []
      ).map((finding) => ({
        id: `r38_${randomUUID()}`,
        ruleId: finding.ruleId,
        clause: finding.clause,
        severity: finding.severity,
        summary: finding.summary,
        detectedAt: nowIso,
      }));

      const normalizedTemplateHash = /^[a-f0-9]{64}$/i.test(
        input.ndaTemplateHash.trim(),
      )
        ? input.ndaTemplateHash.trim().toLowerCase()
        : sha256Hex(input.ndaTemplateHash.trim());

      const gate = await this.repository.createGate({
        teamId: input.teamId,
        dataroomId: input.dataroomId,
        ndaTemplateHash: normalizedTemplateHash,
        requiredQuorum: input.requiredQuorum,
        complianceStandard: input.complianceStandard ?? "ESIGN_EIDAS",
        redlineFindings,
        idempotencyKey: input.idempotencyKey ?? null,
      });

      const evtKey = input.idempotencyKey
        ? `create:${input.idempotencyKey}`
        : `create:${gate.id}`;
      const evtMeta = {
        dataroomId: gate.dataroomId,
        requiredQuorum: gate.requiredQuorum,
        complianceStandard: gate.complianceStandard,
        redlineCount: redlineFindings.length,
      };
      const usageEvent = await this.repository.recordUsageEvent({
        teamId: input.teamId,
        gateId: gate.id,
        actorId: input.actorId,
        eventType: "GATE_CREATED",
        units: 1,
        idempotencyKey: evtKey,
        eventHash: computeEventHash({
          teamId: input.teamId,
          gateId: gate.id,
          actorId: input.actorId,
          eventType: "GATE_CREATED",
          units: 1,
          idempotencyKey: evtKey,
          metadata: evtMeta,
        }),
        metadata: evtMeta,
      });

      const cloudEvent = buildNdaUnlockCloudEvent({
        type: "com.docusend.nda.gate_created",
        teamId: input.teamId,
        gateId: gate.id,
        dataroomId: gate.dataroomId,
        data: {
          status: gate.status,
          requiredQuorum: gate.requiredQuorum,
          complianceStandard: gate.complianceStandard,
          ndaTemplateHash: gate.ndaTemplateHash,
          redlineFindingsCount: redlineFindings.length,
        },
      });

      this.markSuccess(input.teamId);
      return {
        gate,
        deduplicated: false,
        degraded: false,
        cloudEvent,
        usageEvent,
      };
    } catch (err) {
      this.handleUpstreamFailure(input.teamId, err);
    }
  }

  async signGate(input: SignGateServiceInput): Promise<GateMutationResult> {
    this.enforceGuards(input.teamId);

    if (!input.clickwrapAccepted) {
      throw new NdaRoomUnlockError(
        400,
        "CLICKWRAP_REQUIRED",
        "Signer must explicitly accept the NDA clickwrap agreement.",
      );
    }

    // Fail-closed signing secret check before issuing certificate or ACL token
    const secret = this.secretResolver();

    try {
      const gate = await this.repository.findGateById(
        input.teamId,
        input.gateId,
      );
      if (!gate) {
        throw new NdaRoomUnlockError(
          404,
          "GATE_NOT_FOUND",
          `NDA room unlock gate "${input.gateId}" was not found.`,
        );
      }

      if (gate.status === "REVOKED") {
        throw new NdaRoomUnlockError(
          409,
          "GATE_REVOKED",
          "Cannot execute signature on a revoked NDA room unlock gate.",
        );
      }

      if (gate.version !== input.expectedVersion) {
        throw new NdaRoomUnlockError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock mismatch: expected version ${input.expectedVersion}, current version is ${gate.version}.`,
        );
      }

      const normalizedEmail = input.signerEmail.trim().toLowerCase();
      const alreadySigned = gate.signers.some(
        (s) => s.email.toLowerCase() === normalizedEmail,
      );
      if (alreadySigned) {
        throw new NdaRoomUnlockError(
          409,
          "DUPLICATE_SIGNER",
          `Signer "${normalizedEmail}" has already executed this NDA gate.`,
        );
      }

      const signedAt = new Date().toISOString();
      const cert = issueComplianceCertificate({
        teamId: input.teamId,
        gateId: gate.id,
        dataroomId: gate.dataroomId,
        ndaTemplateHash: gate.ndaTemplateHash,
        signerEmail: normalizedEmail,
        signerFullName: input.signerFullName.trim(),
        signedAt,
        complianceStandard: gate.complianceStandard,
        secret,
      });

      const signerEntry: SignerEntry = {
        signerId: `sig_${randomUUID()}`,
        email: normalizedEmail,
        fullName: input.signerFullName.trim(),
        signedAt,
        signatureDigest: cert.signatureDigest,
        certificateId: cert.certificateId,
        certificateSignature: cert.certificateSignature,
        ...(input.ipAddress ? { ipHash: sha256Hex(input.ipAddress) } : {}),
        ...(input.userAgent
          ? { userAgentHash: sha256Hex(input.userAgent) }
          : {}),
      };

      const nextSigners = [...gate.signers, signerEntry];
      const nextSignedCount = nextSigners.length;
      const quorumMet = nextSignedCount >= gate.requiredQuorum;
      const nextStatus: GateStatus = quorumMet ? "UNLOCKED" : "PENDING_QUORUM";

      let issuedAclGrantToken: string | undefined;
      let nextAclGrantTokenHash = gate.aclGrantTokenHash;
      let nextUnlockedAt = gate.unlockedAt;

      if (quorumMet && !gate.aclGrantTokenHash) {
        const grant = generateAclGrantToken();
        issuedAclGrantToken = grant.rawToken;
        nextAclGrantTokenHash = grant.tokenHash;
        nextUnlockedAt = new Date(signedAt);
      }

      const updated = await this.repository.updateGateWithOptimisticLock(
        input.teamId,
        gate.id,
        input.expectedVersion,
        {
          signers: nextSigners,
          signedCount: nextSignedCount,
          status: nextStatus,
          aclGrantTokenHash: nextAclGrantTokenHash,
          unlockedAt: nextUnlockedAt,
        },
      );

      if (!updated) {
        throw new NdaRoomUnlockError(
          409,
          "VERSION_CONFLICT",
          `Concurrent modification detected on gate "${gate.id}".`,
        );
      }

      const signEvtKey = input.idempotencyKey
        ? `sign:${input.idempotencyKey}`
        : `sign:${gate.id}:${signerEntry.signerId}`;
      const signMeta = {
        signerEmailHash: sha256Hex(normalizedEmail),
        certificateId: cert.certificateId,
        signedCount: nextSignedCount,
        requiredQuorum: gate.requiredQuorum,
        status: nextStatus,
      };
      const usageEvent = await this.repository.recordUsageEvent({
        teamId: input.teamId,
        gateId: gate.id,
        actorId: input.actorId,
        eventType: "SIGNER_EXECUTED",
        units: 1,
        idempotencyKey: signEvtKey,
        eventHash: computeEventHash({
          teamId: input.teamId,
          gateId: gate.id,
          actorId: input.actorId,
          eventType: "SIGNER_EXECUTED",
          units: 1,
          idempotencyKey: signEvtKey,
          metadata: signMeta,
        }),
        metadata: signMeta,
      });

      if (quorumMet) {
        const unlockEvtKey = `unlock:${gate.id}:v${updated.version}`;
        const unlockMeta = {
          dataroomId: gate.dataroomId,
          aclGrantTokenHash: nextAclGrantTokenHash,
          signedCount: nextSignedCount,
          complianceStandard: gate.complianceStandard,
        };
        await this.repository.recordUsageEvent({
          teamId: input.teamId,
          gateId: gate.id,
          actorId: input.actorId,
          eventType: "ROOM_UNLOCKED",
          units: 1,
          idempotencyKey: unlockEvtKey,
          eventHash: computeEventHash({
            teamId: input.teamId,
            gateId: gate.id,
            actorId: input.actorId,
            eventType: "ROOM_UNLOCKED",
            units: 1,
            idempotencyKey: unlockEvtKey,
            metadata: unlockMeta,
          }),
          metadata: unlockMeta,
        });
      }

      const cloudEvent = buildNdaUnlockCloudEvent({
        type: quorumMet
          ? "com.docusend.nda.room_unlocked"
          : "com.docusend.nda.signer_executed",
        teamId: input.teamId,
        gateId: updated.id,
        dataroomId: updated.dataroomId,
        data: {
          status: updated.status,
          signedCount: updated.signedCount,
          requiredQuorum: updated.requiredQuorum,
          certificateId: cert.certificateId,
          certificateSignature: cert.certificateSignature,
          aclGrantTokenHash: updated.aclGrantTokenHash,
          complianceStandard: updated.complianceStandard,
          unlockedAt: updated.unlockedAt?.toISOString() ?? null,
        },
      });

      this.markSuccess(input.teamId);
      return {
        gate: updated,
        deduplicated: false,
        degraded: false,
        cloudEvent,
        issuedAclGrantToken,
        usageEvent,
      };
    } catch (err) {
      this.handleUpstreamFailure(input.teamId, err);
    }
  }

  async updateGate(input: UpdateGateServiceInput): Promise<GateMutationResult> {
    this.enforceGuards(input.teamId);
    this.secretResolver();

    try {
      const gate = await this.repository.findGateById(
        input.teamId,
        input.gateId,
      );
      if (!gate) {
        throw new NdaRoomUnlockError(
          404,
          "GATE_NOT_FOUND",
          `NDA room unlock gate "${input.gateId}" was not found.`,
        );
      }
      if (gate.version !== input.expectedVersion) {
        throw new NdaRoomUnlockError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock mismatch: expected version ${input.expectedVersion}, current version is ${gate.version}.`,
        );
      }

      if (input.action === "revoke") {
        const updated = await this.repository.updateGateWithOptimisticLock(
          input.teamId,
          gate.id,
          input.expectedVersion,
          { status: "REVOKED", aclGrantTokenHash: null },
        );
        if (!updated) {
          throw new NdaRoomUnlockError(
            409,
            "VERSION_CONFLICT",
            `Concurrent modification detected on gate "${gate.id}".`,
          );
        }
        const evtKey = input.idempotencyKey
          ? `revoke:${input.idempotencyKey}`
          : `revoke:${gate.id}:v${updated.version}`;
        const metadata = { reason: input.reason ?? "manual_revoke" };
        const usageEvent = await this.repository.recordUsageEvent({
          teamId: input.teamId,
          gateId: gate.id,
          actorId: input.actorId,
          eventType: "GATE_REVOKED",
          units: 1,
          idempotencyKey: evtKey,
          eventHash: computeEventHash({
            teamId: input.teamId,
            gateId: gate.id,
            actorId: input.actorId,
            eventType: "GATE_REVOKED",
            units: 1,
            idempotencyKey: evtKey,
            metadata,
          }),
          metadata,
        });
        const cloudEvent = buildNdaUnlockCloudEvent({
          type: "com.docusend.nda.gate_revoked",
          teamId: input.teamId,
          gateId: updated.id,
          dataroomId: updated.dataroomId,
          data: { status: updated.status, reason: metadata.reason },
        });
        this.markSuccess(input.teamId);
        return {
          gate: updated,
          deduplicated: false,
          degraded: false,
          cloudEvent,
          usageEvent,
        };
      }

      if (input.action === "add_redline") {
        if (!input.redlineFinding) {
          throw new NdaRoomUnlockError(
            400,
            "MISSING_REDLINE_FINDING",
            "redlineFinding is required when action is add_redline.",
          );
        }
        const finding: RedlineFinding = {
          id: `r38_${randomUUID()}`,
          ruleId: input.redlineFinding.ruleId,
          clause: input.redlineFinding.clause,
          severity: input.redlineFinding.severity,
          summary: input.redlineFinding.summary,
          detectedAt: new Date().toISOString(),
        };
        const updated = await this.repository.updateGateWithOptimisticLock(
          input.teamId,
          gate.id,
          input.expectedVersion,
          { redlineFindings: [...gate.redlineFindings, finding] },
        );
        if (!updated) {
          throw new NdaRoomUnlockError(
            409,
            "VERSION_CONFLICT",
            `Concurrent modification detected on gate "${gate.id}".`,
          );
        }
        const evtKey = input.idempotencyKey
          ? `redline:${input.idempotencyKey}`
          : `redline:${gate.id}:${finding.id}`;
        const metadata = {
          findingId: finding.id,
          ruleId: finding.ruleId,
          severity: finding.severity,
        };
        const usageEvent = await this.repository.recordUsageEvent({
          teamId: input.teamId,
          gateId: gate.id,
          actorId: input.actorId,
          eventType: "REDLINE_FLAGGED",
          units: 1,
          idempotencyKey: evtKey,
          eventHash: computeEventHash({
            teamId: input.teamId,
            gateId: gate.id,
            actorId: input.actorId,
            eventType: "REDLINE_FLAGGED",
            units: 1,
            idempotencyKey: evtKey,
            metadata,
          }),
          metadata,
        });
        const cloudEvent = buildNdaUnlockCloudEvent({
          type: "com.docusend.nda.redline_flagged",
          teamId: input.teamId,
          gateId: updated.id,
          dataroomId: updated.dataroomId,
          data: { finding },
        });
        this.markSuccess(input.teamId);
        return {
          gate: updated,
          deduplicated: false,
          degraded: false,
          cloudEvent,
          usageEvent,
        };
      }

      const nextQuorum = input.requiredQuorum ?? gate.requiredQuorum;
      if (nextQuorum < gate.signedCount) {
        throw new NdaRoomUnlockError(
          400,
          "INVALID_QUORUM",
          "requiredQuorum cannot be lower than current signedCount.",
        );
      }
      const updated = await this.repository.updateGateWithOptimisticLock(
        input.teamId,
        gate.id,
        input.expectedVersion,
        {
          requiredQuorum: nextQuorum,
          complianceStandard:
            input.complianceStandard ?? gate.complianceStandard,
        },
      );
      if (!updated) {
        throw new NdaRoomUnlockError(
          409,
          "VERSION_CONFLICT",
          `Concurrent modification detected on gate "${gate.id}".`,
        );
      }
      this.markSuccess(input.teamId);
      return { gate: updated, deduplicated: false, degraded: false };
    } catch (err) {
      this.handleUpstreamFailure(input.teamId, err);
    }
  }

  async deleteGate(teamId: string, gateId: string): Promise<boolean> {
    this.enforceGuards(teamId);
    try {
      const deleted = await this.repository.deleteGateCascade(teamId, gateId);
      this.markSuccess(teamId);
      if (!deleted) {
        throw new NdaRoomUnlockError(
          404,
          "GATE_NOT_FOUND",
          `NDA room unlock gate "${gateId}" was not found.`,
        );
      }
      return true;
    } catch (err) {
      this.handleUpstreamFailure(teamId, err);
    }
  }
}

let defaultServiceInstance: NdaRoomUnlockService | null = null;

export function createDefaultNdaRoomUnlockService(): NdaRoomUnlockService {
  if (!defaultServiceInstance) {
    defaultServiceInstance = new NdaRoomUnlockService({
      repository: new PrismaNdaRoomUnlockRepository(),
    });
  }
  return defaultServiceInstance;
}
