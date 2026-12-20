import {
  createCloudEvent,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  type CloudEventEnvelope,
} from "@/lib/api/v2/docusend-env";

import { computeAuditChecksum } from "./crypto";
import {
  PrismaInvestorPersonaMatcherRepository,
  type InvestorPersonaMatcherRepository,
} from "./repository";
import {
  INVESTOR_PERSONA_MATCHER_EVENT_SOURCE,
  INVESTOR_PERSONA_MATCHER_EVENT_TYPE,
  INVESTOR_PERSONA_MATCHER_FEATURE_ID,
  type BehavioralSignals,
  type CreateInvestorPersonaMatchInput,
  type DeleteInvestorPersonaMatchInput,
  type InvestorPersona,
  type InvestorPersonaDeleteResult,
  type InvestorPersonaMatchRecord,
  type InvestorPersonaMutationResult,
  type InvestorPersonaPayload,
  type InvestorPersonaStatus,
  type ListInvestorPersonaMatchesInput,
  type PersonaClusterResult,
  type UpdateInvestorPersonaMatchInput,
} from "./types";

export class InvestorPersonaServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: { retryAfterSec?: number },
  ) {
    super(message);
    this.name = "InvestorPersonaServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

const PERSONA_KEYWORDS: Record<
  Exclude<InvestorPersona, "OPTED_OUT" | "UNKNOWN">,
  string[]
> = {
  STRATEGIC_ACQUIRER: [
    "synergy",
    "synergies",
    "integration",
    "ip",
    "patent",
    "m&a",
    "acquisition",
    "acquirer",
    "corpdev",
    "corporate",
    "roadmap",
    "api",
    "enterprise",
  ],
  FINANCIAL_SPONSOR: [
    "ebitda",
    "buyout",
    "lbo",
    "leverage",
    "debt",
    "margin",
    "cashflow",
    "cash-flow",
    "sponsor",
    "pe",
    "private-equity",
    "quality-of-earnings",
    "qoe",
  ],
  GROWTH_EQUITY: [
    "arr",
    "nrr",
    "retention",
    "cohort",
    "unit-economics",
    "growth",
    "cac",
    "ltv",
    "expansion",
    "saas",
    "rule-of-40",
  ],
  VENTURE_CAPITAL: [
    "seed",
    "series-a",
    "series-b",
    "tam",
    "moat",
    "vc",
    "ventures",
    "capital",
    "cap-table",
    "team",
    "product",
    "traction",
  ],
  CORPORATE_VC: [
    "cvc",
    "strategic-vc",
    "partnership",
    "ecosystem",
    "pilot",
    "channel",
    "distribution",
    "labs",
  ],
  ANGEL_SYNDICATE: [
    "angel",
    "syndicate",
    "spv",
    "founder",
    "pre-seed",
    "advisor",
  ],
};

export function clusterInvestorPersona(params: {
  inviteDomain: string;
  gdprOptOut: boolean;
  behavioralSignals?: BehavioralSignals | null;
  requestedStatus?: InvestorPersonaStatus;
}): PersonaClusterResult {
  if (params.gdprOptOut) {
    return {
      inferredPersona: "OPTED_OUT",
      thesisScore: 0,
      status: "GDPR_OPTED_OUT",
      matchedKeywords: [],
      clusterWeights: {},
      trackingEnabled: false,
      sanitizedSignals: null,
    };
  }

  const signals = params.behavioralSignals ?? {};
  const tokens: string[] = [];
  const normalizedDomain = params.inviteDomain.toLowerCase();
  tokens.push(...normalizedDomain.split(/[.-]+/).filter(Boolean));
  for (const section of signals.sectionsViewed ?? []) {
    tokens.push(
      ...section
        .toLowerCase()
        .split(/[\s/_,-]+/)
        .filter(Boolean),
    );
  }
  for (const keyword of signals.thesisKeywords ?? []) {
    tokens.push(
      ...keyword
        .toLowerCase()
        .split(/[\s/_,-]+/)
        .filter(Boolean),
    );
  }

  const weights: Record<string, number> = {};
  const matchedKeywords = new Set<string>();

  for (const [persona, keywords] of Object.entries(PERSONA_KEYWORDS)) {
    let score = 0;
    for (const kw of keywords) {
      if (
        tokens.includes(kw) ||
        normalizedDomain.includes(kw.replace(/-/g, ""))
      ) {
        score += 1;
        matchedKeywords.add(kw);
      }
    }
    if (score > 0) {
      weights[persona] = score;
    }
  }

  const engagementBoost =
    Math.min(20, (signals.pageViews ?? 0) * 1.5) +
    Math.min(20, (signals.dwellSeconds ?? 0) / 60) +
    Math.min(10, (signals.downloads ?? 0) * 2.5) +
    (signals.submittedQuestions ? 10 : 0);

  let topPersona: InvestorPersona = "UNKNOWN";
  let topWeight = 0;
  for (const [persona, weight] of Object.entries(weights)) {
    if (weight > topWeight) {
      topWeight = weight;
      topPersona = persona as InvestorPersona;
    }
  }

  if (topPersona === "UNKNOWN" && engagementBoost >= 25) {
    topPersona = "VENTURE_CAPITAL";
  }

  const keywordScore = Math.min(40, topWeight * 12);
  const rawScore =
    topPersona === "UNKNOWN"
      ? engagementBoost * 0.5
      : keywordScore + engagementBoost;
  const thesisScore = Number(Math.max(0, Math.min(100, rawScore)).toFixed(2));

  const status: InvestorPersonaStatus =
    params.requestedStatus === "SEEDED" || params.requestedStatus === "DEGRADED"
      ? params.requestedStatus
      : "MATCHED";

  const sanitizedSignals: BehavioralSignals = {
    pageViews: signals.pageViews ?? 0,
    dwellSeconds: signals.dwellSeconds ?? 0,
    sectionsViewed: [...(signals.sectionsViewed ?? [])],
    downloads: signals.downloads ?? 0,
    submittedQuestions: Boolean(signals.submittedQuestions),
    thesisKeywords: [...(signals.thesisKeywords ?? [])],
  };

  return {
    inferredPersona: topPersona,
    thesisScore,
    status,
    matchedKeywords: Array.from(matchedKeywords).sort(),
    clusterWeights: weights,
    trackingEnabled: true,
    sanitizedSignals,
  };
}

export interface InvestorPersonaMatcherServiceOptions {
  repository?: InvestorPersonaMatcherRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  signingSecret?: string;
  now?: () => number;
}

export class InvestorPersonaMatcherService {
  private readonly repository: InvestorPersonaMatcherRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly signingSecret?: string;
  private readonly now: () => number;

  constructor(options: InvestorPersonaMatcherServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaInvestorPersonaMatcherRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.signingSecret = options.signingSecret;
    this.now = options.now ?? (() => Date.now());
  }

  private assertRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new InvestorPersonaServiceError(
        429,
        "RATE_LIMITED",
        `Rate limit exceeded for team "${teamId}". Retry in ${decision.retryAfterSec}s.`,
        { retryAfterSec: decision.retryAfterSec },
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new InvestorPersonaServiceError(
        503,
        "CIRCUIT_OPEN",
        `Investor persona matcher is temporarily degraded for team "${teamId}".`,
      );
    }
  }

  private buildCloudEvent(
    action: string,
    teamId: string,
    subjectId: string,
    data: Record<string, unknown>,
  ): CloudEventEnvelope<Record<string, unknown>> {
    return createCloudEvent({
      type: INVESTOR_PERSONA_MATCHER_EVENT_TYPE,
      source: INVESTOR_PERSONA_MATCHER_EVENT_SOURCE,
      subject: `${teamId}/${subjectId}`,
      data: {
        featureId: INVESTOR_PERSONA_MATCHER_FEATURE_ID,
        action,
        teamId,
        ...data,
      },
    });
  }

  async listMatches(
    input: ListInvestorPersonaMatchesInput,
  ): Promise<{ records: InvestorPersonaMatchRecord[]; degraded: boolean }> {
    this.assertRateLimit(input.teamId);
    if (this.circuitBreaker.isOpen(input.teamId, this.now())) {
      return { records: [], degraded: true };
    }
    try {
      const records = await this.repository.listByTeam({
        teamId: input.teamId,
        inviteDomain: input.inviteDomain,
        status: input.status,
        limit: input.limit ?? 50,
      });
      this.circuitBreaker.recordSuccess(input.teamId);
      return { records, degraded: false };
    } catch (error) {
      this.circuitBreaker.recordFailure(input.teamId, this.now());
      throw error;
    }
  }

  async getMatchById(
    teamId: string,
    id: string,
  ): Promise<InvestorPersonaMatchRecord> {
    this.assertRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    try {
      const record = await this.repository.findById(teamId, id);
      this.circuitBreaker.recordSuccess(teamId);
      if (!record) {
        throw new InvestorPersonaServiceError(
          404,
          "NOT_FOUND",
          `Investor persona match "${id}" was not found for this team.`,
        );
      }
      return record;
    } catch (error) {
      if (!(error instanceof InvestorPersonaServiceError)) {
        this.circuitBreaker.recordFailure(teamId, this.now());
      }
      throw error;
    }
  }

  async createMatch(
    input: CreateInvestorPersonaMatchInput,
    actorUserId: string,
  ): Promise<InvestorPersonaMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    try {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        this.circuitBreaker.recordSuccess(input.teamId);
        return {
          record: existing,
          idempotentReplay: true,
          degraded: existing.status === "DEGRADED",
          event: this.buildCloudEvent(
            "replayed",
            existing.teamId,
            existing.id,
            {
              idempotencyKey: existing.idempotencyKey,
              inviteDomain: existing.inviteDomain,
              inferredPersona: existing.inferredPersona,
              thesisScore: existing.thesisScore,
              gdprOptOut: existing.gdprOptOut,
              status: existing.status,
              version: existing.version,
            },
          ),
        };
      }

      const gdprOptOut = Boolean(input.gdprOptOut);
      const cluster = clusterInvestorPersona({
        inviteDomain: input.inviteDomain,
        gdprOptOut,
        behavioralSignals: input.behavioralSignals,
        requestedStatus: input.status,
      });

      const payloadJson: InvestorPersonaPayload = {
        behavioralSignals: cluster.sanitizedSignals,
        matchedKeywords: cluster.matchedKeywords,
        clusterWeights: cluster.clusterWeights,
        trackingEnabled: cluster.trackingEnabled,
        gdprOptOutReason: gdprOptOut ? (input.gdprOptOutReason ?? null) : null,
        degradedReason:
          cluster.status === "DEGRADED" ? "Manually marked degraded" : null,
        notes: input.notes ?? null,
      };

      const version = 1;
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          inviteDomain: input.inviteDomain,
          inferredPersona: cluster.inferredPersona,
          thesisScore: cluster.thesisScore,
          gdprOptOut,
          status: cluster.status,
          version,
          payloadJson,
        },
        this.signingSecret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        inviteDomain: input.inviteDomain.toLowerCase(),
        inferredPersona: cluster.inferredPersona,
        thesisScore: cluster.thesisScore,
        gdprOptOut,
        status: cluster.status,
        version,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        record: created,
        idempotentReplay: false,
        degraded: created.status === "DEGRADED",
        event: this.buildCloudEvent("created", created.teamId, created.id, {
          idempotencyKey: created.idempotencyKey,
          inviteDomain: created.inviteDomain,
          inferredPersona: created.inferredPersona,
          thesisScore: created.thesisScore,
          gdprOptOut: created.gdprOptOut,
          status: created.status,
          version: created.version,
          auditChecksum: created.auditChecksum,
        }),
      };
    } catch (error) {
      if (!(error instanceof InvestorPersonaServiceError)) {
        this.circuitBreaker.recordFailure(input.teamId, this.now());
      }
      throw error;
    }
  }

  async updateMatch(
    input: UpdateInvestorPersonaMatchInput,
  ): Promise<InvestorPersonaMutationResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    try {
      const existing = await this.repository.findById(input.teamId, input.id);
      if (!existing) {
        throw new InvestorPersonaServiceError(
          404,
          "NOT_FOUND",
          `Investor persona match "${input.id}" was not found for this team.`,
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new InvestorPersonaServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict: expected version ${input.expectedVersion}, actual version ${existing.version}.`,
        );
      }

      const nextGdprOptOut =
        input.gdprOptOut !== undefined ? input.gdprOptOut : existing.gdprOptOut;

      const requestedStatus = nextGdprOptOut
        ? "GDPR_OPTED_OUT"
        : (input.status ?? existing.status);

      const cluster = clusterInvestorPersona({
        inviteDomain: existing.inviteDomain,
        gdprOptOut: nextGdprOptOut,
        behavioralSignals:
          input.behavioralSignals ?? existing.payloadJson?.behavioralSignals,
        requestedStatus,
      });

      const payloadJson: InvestorPersonaPayload = {
        behavioralSignals: cluster.sanitizedSignals,
        matchedKeywords: cluster.matchedKeywords,
        clusterWeights: cluster.clusterWeights,
        trackingEnabled: cluster.trackingEnabled,
        gdprOptOutReason: nextGdprOptOut
          ? (input.gdprOptOutReason ??
            existing.payloadJson?.gdprOptOutReason ??
            null)
          : null,
        degradedReason:
          cluster.status === "DEGRADED"
            ? (existing.payloadJson?.degradedReason ?? "Marked degraded")
            : null,
        notes:
          input.notes !== undefined
            ? input.notes
            : (existing.payloadJson?.notes ?? null),
      };

      const nextVersion = existing.version + 1;
      const auditChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          inviteDomain: existing.inviteDomain,
          inferredPersona: cluster.inferredPersona,
          thesisScore: cluster.thesisScore,
          gdprOptOut: nextGdprOptOut,
          status: cluster.status,
          version: nextVersion,
          payloadJson,
        },
        this.signingSecret,
      );

      const updated = await this.repository.updateWithVersion({
        teamId: existing.teamId,
        id: existing.id,
        expectedVersion: input.expectedVersion,
        data: {
          inferredPersona: cluster.inferredPersona,
          thesisScore: cluster.thesisScore,
          gdprOptOut: nextGdprOptOut,
          status: cluster.status,
          version: nextVersion,
          auditChecksum,
          payloadJson,
        },
      });

      if (!updated) {
        throw new InvestorPersonaServiceError(
          409,
          "VERSION_CONFLICT",
          `Optimistic lock conflict while updating "${existing.id}".`,
        );
      }

      this.circuitBreaker.recordSuccess(input.teamId);

      return {
        record: updated,
        idempotentReplay: false,
        degraded: updated.status === "DEGRADED",
        event: this.buildCloudEvent("updated", updated.teamId, updated.id, {
          idempotencyKey: updated.idempotencyKey,
          inviteDomain: updated.inviteDomain,
          inferredPersona: updated.inferredPersona,
          thesisScore: updated.thesisScore,
          gdprOptOut: updated.gdprOptOut,
          status: updated.status,
          version: updated.version,
          auditChecksum: updated.auditChecksum,
        }),
      };
    } catch (error) {
      if (!(error instanceof InvestorPersonaServiceError)) {
        this.circuitBreaker.recordFailure(input.teamId, this.now());
      }
      throw error;
    }
  }

  async deleteMatch(
    input: DeleteInvestorPersonaMatchInput,
  ): Promise<InvestorPersonaDeleteResult> {
    this.assertRateLimit(input.teamId);
    this.assertCircuitClosed(input.teamId);

    try {
      const deleted = await this.repository.deleteById(input.teamId, input.id);
      if (!deleted) {
        throw new InvestorPersonaServiceError(
          404,
          "NOT_FOUND",
          `Investor persona match "${input.id}" was not found for this team.`,
        );
      }
      this.circuitBreaker.recordSuccess(input.teamId);
      return {
        id: input.id,
        teamId: input.teamId,
        deleted: true,
        event: this.buildCloudEvent("deleted", input.teamId, input.id, {
          deleted: true,
        }),
      };
    } catch (error) {
      if (!(error instanceof InvestorPersonaServiceError)) {
        this.circuitBreaker.recordFailure(input.teamId, this.now());
      }
      throw error;
    }
  }
}
