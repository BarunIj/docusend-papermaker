import { randomUUID } from "node:crypto";

import type { AuthenticatedTeamContext } from "@/lib/api/v2/docusend-auth";
import {
  createCloudEvent,
  EnvConfigError,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
} from "@/lib/api/v2/docusend-env";
import type { SseProgressFrame } from "@/lib/api/v2/docusend-env";

import {
  computeCertFingerprintSha256,
  computeDomainAuditChecksum,
  generateDnsVerificationToken,
  verifyDnsVerificationToken,
} from "./crypto";
import {
  PrismaWhiteLabelDomainRepository,
  type WhiteLabelDomainRepository,
} from "./repository";
import {
  createWhiteLabelDomainSchema,
  deleteWhiteLabelDomainSchema,
  listWhiteLabelDomainsQuerySchema,
  updateWhiteLabelDomainSchema,
} from "./schema";
import {
  TEAM_ISOLATE_CPU_MS_QUOTA,
  TEAM_ISOLATE_MEMORY_MB_QUOTA,
  TEAM_MAX_DOMAINS_QUOTA,
  WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
  WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
  WhiteLabelDomainError,
  type TeamIsolateQuotas,
  type WhiteLabelDomainDeleteResult,
  type WhiteLabelDomainMutationResult,
  type WhiteLabelDomainRecord,
  type WhiteLabelDomainStatus,
  type WhiteLabelTlsStatus,
} from "./types";

export interface WhiteLabelDomainServiceOptions {
  repository?: WhiteLabelDomainRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  teamQuotas?: Partial<TeamIsolateQuotas>;
}

const DEFAULT_TEAM_QUOTAS: TeamIsolateQuotas = {
  maxDomains: TEAM_MAX_DOMAINS_QUOTA,
  maxTotalMemoryMb: TEAM_ISOLATE_MEMORY_MB_QUOTA,
  maxTotalCpuMs: TEAM_ISOLATE_CPU_MS_QUOTA,
};

function isPrismaUniqueConflict(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export class WhiteLabelDomainService {
  public readonly repository: WhiteLabelDomainRepository;
  public readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  public readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly teamQuotas: TeamIsolateQuotas;

  constructor(options: WhiteLabelDomainServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaWhiteLabelDomainRepository();
    this.circuitBreaker =
      options.circuitBreaker ?? new TenantSlidingWindowCircuitBreaker();
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter();
    this.teamQuotas = {
      ...DEFAULT_TEAM_QUOTAS,
      ...(options.teamQuotas ?? {}),
    };
  }

  private enforceTenantGuards(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId)) {
      throw new WhiteLabelDomainError(
        503,
        "CIRCUIT_BREAKER_OPEN",
        "White-label domain service temporarily unavailable for this tenant; circuit breaker is open.",
      );
    }

    const rate = this.rateLimiter.consume(teamId, 1);
    if (!rate.allowed) {
      throw new WhiteLabelDomainError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many white-label domain requests for this tenant.",
        {
          retryAfterSec: rate.retryAfterSec,
          remaining: rate.remaining,
        },
      );
    }
  }

  private async runProtected<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.enforceTenantGuards(teamId);
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (err) {
      if (
        !(err instanceof WhiteLabelDomainError) &&
        !(err instanceof EnvConfigError)
      ) {
        this.circuitBreaker.recordFailure(teamId);
      }
      throw err;
    }
  }

  private assertTeamIsolateQuotas(params: {
    existingDomains: WhiteLabelDomainRecord[];
    excludeDomainId?: string;
    nextMemoryMb: number;
    nextCpuMs: number;
    isCreate: boolean;
  }): void {
    const activeOthers = params.existingDomains.filter(
      (d) => d.id !== params.excludeDomainId && d.status !== "REVOKED",
    );

    if (params.isCreate && activeOthers.length >= this.teamQuotas.maxDomains) {
      throw new WhiteLabelDomainError(
        400,
        "TEAM_DOMAIN_QUOTA_EXCEEDED",
        `Team has reached the maximum of ${this.teamQuotas.maxDomains} white-label domains.`,
      );
    }

    const totalMemoryMb =
      activeOthers.reduce((acc, d) => acc + d.isolateMemoryMb, 0) +
      params.nextMemoryMb;
    if (totalMemoryMb > this.teamQuotas.maxTotalMemoryMb) {
      throw new WhiteLabelDomainError(
        400,
        "ISOLATE_MEMORY_QUOTA_EXCEEDED",
        `Requested isolate memory exceeds team quota (${totalMemoryMb}MB > ${this.teamQuotas.maxTotalMemoryMb}MB).`,
        {
          requestedTotalMemoryMb: totalMemoryMb,
          maxTotalMemoryMb: this.teamQuotas.maxTotalMemoryMb,
        },
      );
    }

    const totalCpuMs =
      activeOthers.reduce((acc, d) => acc + d.isolateCpuMs, 0) +
      params.nextCpuMs;
    if (totalCpuMs > this.teamQuotas.maxTotalCpuMs) {
      throw new WhiteLabelDomainError(
        400,
        "ISOLATE_CPU_QUOTA_EXCEEDED",
        `Requested isolate CPU time exceeds team quota (${totalCpuMs}ms > ${this.teamQuotas.maxTotalCpuMs}ms).`,
        {
          requestedTotalCpuMs: totalCpuMs,
          maxTotalCpuMs: this.teamQuotas.maxTotalCpuMs,
        },
      );
    }
  }

  async listDomains(
    ctx: AuthenticatedTeamContext,
    rawQuery: unknown,
  ): Promise<{
    domains: WhiteLabelDomainRecord[];
    event: ReturnType<typeof createCloudEvent>;
    sseFrames: SseProgressFrame[];
  }> {
    const query = listWhiteLabelDomainsQuerySchema.parse(rawQuery);
    if (query.teamId !== ctx.teamId) {
      throw new WhiteLabelDomainError(
        403,
        "TENANT_MISMATCH",
        "Query teamId does not match authenticated team.",
      );
    }

    return this.runProtected(ctx.teamId, async () => {
      let domains: WhiteLabelDomainRecord[];
      if (query.id) {
        const single = await this.repository.findById(ctx.teamId, query.id);
        domains = single ? [single] : [];
      } else {
        domains = await this.repository.listByTeam(ctx.teamId, {
          status: query.status,
          hostname: query.hostname,
        });
      }

      const event = createCloudEvent({
        type: WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
        source: WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
        subject: `team/${ctx.teamId}/domains`,
        data: {
          action: "LIST",
          teamId: ctx.teamId,
          count: domains.length,
          actorUserId: ctx.userId,
        },
      });

      const sseFrames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "fetched",
            teamId: ctx.teamId,
            count: domains.length,
          },
        },
        {
          event: "complete",
          data: {
            domains,
            cloudEvent: event,
          },
        },
      ];

      return { domains, event, sseFrames };
    });
  }

  async createDomain(
    ctx: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<WhiteLabelDomainMutationResult> {
    const input = createWhiteLabelDomainSchema.parse(rawInput);
    if (input.teamId !== ctx.teamId) {
      throw new WhiteLabelDomainError(
        403,
        "TENANT_MISMATCH",
        "Request teamId does not match authenticated team.",
      );
    }

    const idempotencyKey =
      input.idempotencyKey ?? `f08-${ctx.teamId}-${randomUUID()}`;

    return this.runProtected(ctx.teamId, async () => {
      const existingByIdem = await this.repository.findByIdempotencyKey(
        ctx.teamId,
        idempotencyKey,
      );
      if (existingByIdem) {
        const replayEvent = createCloudEvent({
          type: WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
          source: WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
          subject: `team/${ctx.teamId}/domains/${existingByIdem.id}`,
          data: {
            action: "CREATE_REPLAY",
            teamId: ctx.teamId,
            domainId: existingByIdem.id,
            hostname: existingByIdem.hostname,
            version: existingByIdem.version,
            idempotentReplay: true,
          },
        });
        return {
          domain: existingByIdem,
          idempotentReplay: true,
          event: replayEvent,
          sseFrames: [
            {
              event: "progress",
              data: {
                stage: "idempotent_replay",
                domainId: existingByIdem.id,
                hostname: existingByIdem.hostname,
              },
            },
            {
              event: "complete",
              data: {
                domain: existingByIdem,
                idempotentReplay: true,
                cloudEvent: replayEvent,
              },
            },
          ],
        };
      }

      const existingByHost = await this.repository.findByHostname(
        ctx.teamId,
        input.hostname,
      );
      if (existingByHost) {
        throw new WhiteLabelDomainError(
          409,
          "HOSTNAME_ALREADY_EXISTS",
          `Hostname "${input.hostname}" is already registered for this team.`,
        );
      }

      const teamDomains = await this.repository.listByTeam(ctx.teamId);
      this.assertTeamIsolateQuotas({
        existingDomains: teamDomains,
        nextMemoryMb: input.isolateMemoryMb,
        nextCpuMs: input.isolateCpuMs,
        isCreate: true,
      });

      const verificationToken = generateDnsVerificationToken({
        teamId: ctx.teamId,
        hostname: input.hostname,
      });

      const status: WhiteLabelDomainStatus = "PENDING_DNS";
      const tlsStatus: WhiteLabelTlsStatus = "PENDING";
      const version = 1;
      const auditChecksum = computeDomainAuditChecksum({
        teamId: ctx.teamId,
        hostname: input.hostname,
        verificationToken,
        dnsVerified: false,
        tlsStatus,
        isolateMemoryMb: input.isolateMemoryMb,
        isolateCpuMs: input.isolateCpuMs,
        status,
        version,
        payloadJson: input.payloadJson,
      });

      let created: WhiteLabelDomainRecord;
      try {
        created = await this.repository.create({
          teamId: ctx.teamId,
          idempotencyKey,
          hostname: input.hostname,
          verificationToken,
          dnsVerified: false,
          tlsStatus,
          isolateMemoryMb: input.isolateMemoryMb,
          isolateCpuMs: input.isolateCpuMs,
          status,
          version,
          auditChecksum,
          payloadJson: input.payloadJson,
          createdByUserId: ctx.userId,
        });
      } catch (err) {
        if (isPrismaUniqueConflict(err)) {
          throw new WhiteLabelDomainError(
            409,
            "DOMAIN_CONFLICT",
            `Domain "${input.hostname}" or idempotencyKey already exists.`,
          );
        }
        throw err;
      }

      const event = createCloudEvent({
        type: WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
        source: WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
        subject: `team/${ctx.teamId}/domains/${created.id}`,
        data: {
          action: "CREATED",
          teamId: ctx.teamId,
          domainId: created.id,
          hostname: created.hostname,
          status: created.status,
          tlsStatus: created.tlsStatus,
          version: created.version,
          actorUserId: ctx.userId,
        },
      });

      const sseFrames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "dns_token_minted",
            domainId: created.id,
            hostname: created.hostname,
          },
        },
        {
          event: "complete",
          data: {
            domain: created,
            idempotentReplay: false,
            cloudEvent: event,
          },
        },
      ];

      return {
        domain: created,
        idempotentReplay: false,
        event,
        sseFrames,
      };
    });
  }

  async updateDomain(
    ctx: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<WhiteLabelDomainMutationResult> {
    const input = updateWhiteLabelDomainSchema.parse(rawInput);
    if (input.teamId !== ctx.teamId) {
      throw new WhiteLabelDomainError(
        403,
        "TENANT_MISMATCH",
        "Request teamId does not match authenticated team.",
      );
    }

    return this.runProtected(ctx.teamId, async () => {
      const existing = await this.repository.findById(ctx.teamId, input.id);
      if (!existing) {
        throw new WhiteLabelDomainError(
          404,
          "DOMAIN_NOT_FOUND",
          `White-label domain "${input.id}" was not found.`,
        );
      }

      if (existing.version !== input.version) {
        throw new WhiteLabelDomainError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${existing.version}, received ${input.version}.`,
          {
            currentVersion: existing.version,
            providedVersion: input.version,
          },
        );
      }

      let nextDnsVerified = existing.dnsVerified;
      let nextTlsStatus: WhiteLabelTlsStatus = existing.tlsStatus;
      let nextStatus: WhiteLabelDomainStatus = existing.status;
      const nextMemoryMb = input.isolateMemoryMb ?? existing.isolateMemoryMb;
      const nextCpuMs = input.isolateCpuMs ?? existing.isolateCpuMs;
      const nextPayload =
        input.payloadJson !== undefined
          ? { ...existing.payloadJson, ...input.payloadJson }
          : existing.payloadJson;

      const sseFrames: SseProgressFrame[] = [];

      if (
        input.isolateMemoryMb !== undefined ||
        input.isolateCpuMs !== undefined
      ) {
        const teamDomains = await this.repository.listByTeam(ctx.teamId);
        this.assertTeamIsolateQuotas({
          existingDomains: teamDomains,
          excludeDomainId: existing.id,
          nextMemoryMb,
          nextCpuMs,
          isCreate: false,
        });
      }

      if (input.action === "VERIFY_DNS") {
        const verified = verifyDnsVerificationToken({
          teamId: ctx.teamId,
          hostname: existing.hostname,
          expectedToken: existing.verificationToken,
          presentedToken: input.dnsTxtValue ?? "",
        });
        if (!verified) {
          throw new WhiteLabelDomainError(
            400,
            "DNS_VERIFICATION_FAILED",
            "DNS TXT verification token did not match HMAC signature.",
          );
        }
        nextDnsVerified = true;
        nextStatus = "DNS_VERIFIED";
        nextTlsStatus = "ISSUING";
        sseFrames.push({
          event: "progress",
          data: {
            stage: "dns_verified",
            domainId: existing.id,
            hostname: existing.hostname,
          },
        });
      } else if (input.action === "PROVISION_TLS") {
        if (!existing.dnsVerified) {
          throw new WhiteLabelDomainError(
            409,
            "DNS_NOT_VERIFIED",
            "DNS ownership must be verified before provisioning TLS certificates.",
          );
        }
        const now = new Date();
        const defaultExpires = new Date(
          now.getTime() + 90 * 24 * 60 * 60 * 1000,
        );
        const fingerprintSha256 =
          input.certificate?.fingerprintSha256 ??
          computeCertFingerprintSha256({
            teamId: ctx.teamId,
            domainId: existing.id,
            hostname: existing.hostname,
            issuedAtIso: now.toISOString(),
          });
        const issuer = input.certificate?.issuer ?? "Let's Encrypt R3";
        const expiresAt = input.certificate?.expiresAt ?? defaultExpires;

        await this.repository.addCertificate({
          domainId: existing.id,
          teamId: ctx.teamId,
          fingerprintSha256,
          issuer,
          expiresAt,
        });

        nextTlsStatus = "ACTIVE";
        nextStatus = "ACTIVE";
        sseFrames.push({
          event: "progress",
          data: {
            stage: "tls_certificate_issued",
            domainId: existing.id,
            fingerprintSha256,
            issuer,
          },
        });
      } else if (input.action === "SUSPEND") {
        nextStatus = "SUSPENDED";
      } else if (input.action === "ACTIVATE") {
        if (!existing.dnsVerified) {
          throw new WhiteLabelDomainError(
            409,
            "DNS_NOT_VERIFIED",
            "Cannot activate domain before DNS verification completes.",
          );
        }
        nextStatus = "ACTIVE";
      }

      const nextVersion = existing.version + 1;
      const auditChecksum = computeDomainAuditChecksum({
        teamId: ctx.teamId,
        hostname: existing.hostname,
        verificationToken: existing.verificationToken,
        dnsVerified: nextDnsVerified,
        tlsStatus: nextTlsStatus,
        isolateMemoryMb: nextMemoryMb,
        isolateCpuMs: nextCpuMs,
        status: nextStatus,
        version: nextVersion,
        payloadJson: nextPayload,
      });

      const updated = await this.repository.updateWithOptimisticLock(
        ctx.teamId,
        existing.id,
        existing.version,
        {
          dnsVerified: nextDnsVerified,
          tlsStatus: nextTlsStatus,
          isolateMemoryMb: nextMemoryMb,
          isolateCpuMs: nextCpuMs,
          status: nextStatus,
          auditChecksum,
          payloadJson: nextPayload,
        },
      );

      if (!updated) {
        throw new WhiteLabelDomainError(
          409,
          "VERSION_CONFLICT",
          "Optimistic locking conflict detected while updating white-label domain.",
        );
      }

      const event = createCloudEvent({
        type: WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
        source: WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
        subject: `team/${ctx.teamId}/domains/${updated.id}`,
        data: {
          action: input.action,
          teamId: ctx.teamId,
          domainId: updated.id,
          hostname: updated.hostname,
          dnsVerified: updated.dnsVerified,
          tlsStatus: updated.tlsStatus,
          status: updated.status,
          version: updated.version,
          actorUserId: ctx.userId,
        },
      });

      sseFrames.push({
        event: "complete",
        data: {
          domain: updated,
          cloudEvent: event,
        },
      });

      return {
        domain: updated,
        idempotentReplay: false,
        event,
        sseFrames,
      };
    });
  }

  async deleteDomain(
    ctx: AuthenticatedTeamContext,
    rawInput: unknown,
  ): Promise<WhiteLabelDomainDeleteResult> {
    const input = deleteWhiteLabelDomainSchema.parse(rawInput);
    if (input.teamId !== ctx.teamId) {
      throw new WhiteLabelDomainError(
        403,
        "TENANT_MISMATCH",
        "Request teamId does not match authenticated team.",
      );
    }

    return this.runProtected(ctx.teamId, async () => {
      const existing = await this.repository.findById(ctx.teamId, input.id);
      if (!existing) {
        throw new WhiteLabelDomainError(
          404,
          "DOMAIN_NOT_FOUND",
          `White-label domain "${input.id}" was not found.`,
        );
      }

      if (input.version !== undefined && existing.version !== input.version) {
        throw new WhiteLabelDomainError(
          409,
          "VERSION_CONFLICT",
          `Optimistic locking conflict: expected version ${existing.version}, received ${input.version}.`,
        );
      }

      const deleted = await this.repository.deleteCascade(ctx.teamId, input.id);
      if (!deleted) {
        throw new WhiteLabelDomainError(
          404,
          "DOMAIN_NOT_FOUND",
          `White-label domain "${input.id}" was already deleted.`,
        );
      }

      const event = createCloudEvent({
        type: WHITE_LABEL_DOMAIN_CLOUD_EVENT_TYPE,
        source: WHITE_LABEL_DOMAIN_CLOUD_EVENT_SOURCE,
        subject: `team/${ctx.teamId}/domains/${input.id}`,
        data: {
          action: "DELETED",
          teamId: ctx.teamId,
          domainId: input.id,
          hostname: existing.hostname,
          actorUserId: ctx.userId,
        },
      });

      const sseFrames: SseProgressFrame[] = [
        {
          event: "progress",
          data: {
            stage: "cascade_deleted",
            domainId: input.id,
            hostname: existing.hostname,
          },
        },
        {
          event: "complete",
          data: {
            deleted: true,
            id: input.id,
            cloudEvent: event,
          },
        },
      ];

      return {
        deleted: true,
        id: input.id,
        teamId: ctx.teamId,
        event,
        sseFrames,
      };
    });
  }
}
