import {
  type CloudEventEnvelope,
  TenantSlidingWindowCircuitBreaker,
  TenantTokenBucketRateLimiter,
  createCloudEvent,
} from "@/lib/api/v2/docusend-env";

import {
  computeAuditChecksum,
  resolveMaReadinessSigningSecret,
} from "./crypto";
import {
  type MaReadinessScorerRepository,
  PrismaMaReadinessScorerRepository,
} from "./repository";
import {
  type CoverageEvaluationResult,
  type CreateMaReadinessScoreInput,
  FEATURE_ID,
  type ListMaReadinessScoresInput,
  MA_READINESS_EVENT_SOURCE,
  MA_READINESS_EVENT_TYPE,
  type MaReadinessEventData,
  type MaReadinessScoreRecord,
  type MaReadinessStatus,
  READY_COVERAGE_THRESHOLD_PCT,
  type UpdateMaReadinessScoreInput,
} from "./types";

export const SECTOR_TAXONOMY_CHECKLISTS: Record<string, string[]> = {
  SAAS: [
    "certificate_of_incorporation",
    "bylaws",
    "cap_table",
    "audited_financials_3y",
    "arr_cohort_metrics",
    "customer_contracts_top20",
    "ip_assignment_agreements",
    "soc2_security_report",
    "employment_agreements",
    "tax_returns_3y",
  ],
  FINTECH: [
    "certificate_of_incorporation",
    "bylaws",
    "cap_table",
    "audited_financials_3y",
    "regulatory_licenses",
    "aml_kyc_policy",
    "pci_dss_attestation",
    "bank_partner_agreements",
    "litigation_disclosure",
    "tax_returns_3y",
  ],
  HEALTHCARE: [
    "certificate_of_incorporation",
    "bylaws",
    "cap_table",
    "audited_financials_3y",
    "hipaa_compliance_audit",
    "clinical_licenses",
    "payer_contracts",
    "malpractice_insurance",
    "employment_agreements",
    "tax_returns_3y",
  ],
  MANUFACTURING: [
    "certificate_of_incorporation",
    "bylaws",
    "cap_table",
    "audited_financials_3y",
    "environmental_permits",
    "supply_chain_contracts",
    "equipment_leases",
    "real_property_deeds",
    "union_and_labor_agreements",
    "tax_returns_3y",
  ],
  GENERAL_CORPORATE: [
    "certificate_of_incorporation",
    "bylaws",
    "cap_table",
    "audited_financials_3y",
    "material_contracts",
    "ip_assignment_agreements",
    "insurance_policies",
    "employment_agreements",
    "litigation_disclosure",
    "tax_returns_3y",
  ],
};

function normalizeDocToken(doc: string): string {
  return doc.trim().toLowerCase().replace(/\s+/g, "_");
}

export function getChecklistForSector(sectorTaxonomy: string): string[] {
  const key = sectorTaxonomy
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  return [
    ...(SECTOR_TAXONOMY_CHECKLISTS[key] ??
      SECTOR_TAXONOMY_CHECKLISTS.GENERAL_CORPORATE),
  ];
}

export function evaluateChecklistCoverage(params: {
  sectorTaxonomy: string;
  presentDocs: string[];
  requiredDocs?: string[];
}): CoverageEvaluationResult {
  const normalizedSector = params.sectorTaxonomy
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
  const requiredRaw =
    params.requiredDocs && params.requiredDocs.length > 0
      ? params.requiredDocs
      : getChecklistForSector(normalizedSector);

  const uniqueRequired: string[] = [];
  const seenRequired = new Set<string>();
  for (const doc of requiredRaw) {
    const token = normalizeDocToken(doc);
    if (token && !seenRequired.has(token)) {
      seenRequired.add(token);
      uniqueRequired.push(token);
    }
  }

  const presentSet = new Set<string>();
  const uniquePresent: string[] = [];
  for (const doc of params.presentDocs) {
    const token = normalizeDocToken(doc);
    if (token && !presentSet.has(token)) {
      presentSet.add(token);
      uniquePresent.push(token);
    }
  }

  const missingDocs = uniqueRequired.filter((doc) => !presentSet.has(doc));
  const matchedCount = uniqueRequired.length - missingDocs.length;
  const coveragePct =
    uniqueRequired.length === 0
      ? 0
      : Math.round((matchedCount / uniqueRequired.length) * 10000) / 100;

  let status: MaReadinessStatus;
  if (coveragePct >= READY_COVERAGE_THRESHOLD_PCT) {
    status = "READY";
  } else if (coveragePct > 0) {
    status = "NEEDS_REMEDIATION";
  } else {
    status = "INCOMPLETE";
  }

  return {
    sectorTaxonomy: normalizedSector,
    requiredDocs: uniqueRequired,
    presentDocs: uniquePresent,
    missingDocs,
    coveragePct,
    status,
  };
}

export class MaReadinessScorerError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "MaReadinessScorerError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface MaReadinessScorerServiceOptions {
  repository?: MaReadinessScorerRepository;
  circuitBreaker?: TenantSlidingWindowCircuitBreaker;
  rateLimiter?: TenantTokenBucketRateLimiter;
  secretResolver?: () => string;
  now?: () => number;
}

export interface MaReadinessMutationResult {
  record: MaReadinessScoreRecord;
  deduplicated?: boolean;
  event: CloudEventEnvelope<MaReadinessEventData>;
}

export interface MaReadinessDeleteResult {
  deleted: boolean;
  id: string;
  event: CloudEventEnvelope<MaReadinessEventData>;
}

export class MaReadinessScorerService {
  private readonly repository: MaReadinessScorerRepository;
  private readonly circuitBreaker: TenantSlidingWindowCircuitBreaker;
  private readonly rateLimiter: TenantTokenBucketRateLimiter;
  private readonly secretResolver: () => string;
  private readonly now: () => number;

  constructor(options: MaReadinessScorerServiceOptions = {}) {
    this.repository =
      options.repository ?? new PrismaMaReadinessScorerRepository();
    this.circuitBreaker =
      options.circuitBreaker ??
      new TenantSlidingWindowCircuitBreaker(5, 30_000, 15_000);
    this.rateLimiter =
      options.rateLimiter ?? new TenantTokenBucketRateLimiter(60, 1);
    this.secretResolver =
      options.secretResolver ?? resolveMaReadinessSigningSecret;
    this.now = options.now ?? Date.now;
  }

  private assertRateLimit(teamId: string): void {
    const decision = this.rateLimiter.consume(teamId, 1, this.now());
    if (!decision.allowed) {
      throw new MaReadinessScorerError(
        429,
        "RATE_LIMIT_EXCEEDED",
        "Too many requests for this team. Please retry shortly.",
        decision.retryAfterSec,
      );
    }
  }

  private assertCircuitClosed(teamId: string): void {
    if (this.circuitBreaker.isOpen(teamId, this.now())) {
      throw new MaReadinessScorerError(
        503,
        "DEGRADED_CIRCUIT_OPEN",
        "Service temporarily degraded for this team due to repeated upstream failures.",
      );
    }
  }

  private buildEvent(params: {
    action: MaReadinessEventData["action"];
    record: MaReadinessScoreRecord;
    actorUserId: string;
  }): CloudEventEnvelope<MaReadinessEventData> {
    return createCloudEvent<MaReadinessEventData>({
      type: MA_READINESS_EVENT_TYPE,
      source: MA_READINESS_EVENT_SOURCE,
      subject: `${params.record.teamId}/${params.record.id}`,
      data: {
        featureId: FEATURE_ID,
        action: params.action,
        recordId: params.record.id,
        teamId: params.record.teamId,
        actorUserId: params.actorUserId,
        sectorTaxonomy: params.record.sectorTaxonomy,
        coveragePct: params.record.coveragePct,
        status: params.record.status,
        version: params.record.version,
        auditChecksum: params.record.auditChecksum,
      },
    });
  }

  private async runProtected<T>(
    teamId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.assertRateLimit(teamId);
    this.assertCircuitClosed(teamId);
    try {
      const result = await fn();
      this.circuitBreaker.recordSuccess(teamId);
      return result;
    } catch (error) {
      if (error instanceof MaReadinessScorerError) {
        throw error;
      }
      this.circuitBreaker.recordFailure(teamId, this.now());
      throw error;
    }
  }

  async listScores(
    input: ListMaReadinessScoresInput,
  ): Promise<MaReadinessScoreRecord[]> {
    return this.runProtected(input.teamId, () =>
      this.repository.listByTeam(input),
    );
  }

  async getScore(id: string, teamId: string): Promise<MaReadinessScoreRecord> {
    return this.runProtected(teamId, async () => {
      const record = await this.repository.findById(id, teamId);
      if (!record) {
        throw new MaReadinessScorerError(
          404,
          "NOT_FOUND",
          "M&A readiness score record not found for this team.",
        );
      }
      return record;
    });
  }

  async createScore(
    input: CreateMaReadinessScoreInput,
    actorUserId: string,
  ): Promise<MaReadinessMutationResult> {
    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findByIdempotencyKey(
        input.teamId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          record: existing,
          deduplicated: true,
          event: this.buildEvent({
            action: "created",
            record: existing,
            actorUserId,
          }),
        };
      }

      const evaluation = evaluateChecklistCoverage({
        sectorTaxonomy: input.sectorTaxonomy,
        presentDocs: input.presentDocs,
        requiredDocs: input.requiredDocs,
      });

      const payloadJson: Record<string, unknown> = {
        featureId: FEATURE_ID,
        requiredDocs: evaluation.requiredDocs,
        presentDocs: evaluation.presentDocs,
        thresholdPct: READY_COVERAGE_THRESHOLD_PCT,
        metadata: input.metadata ?? {},
      };

      const secret = this.secretResolver();
      const auditChecksum = computeAuditChecksum(
        {
          teamId: input.teamId,
          idempotencyKey: input.idempotencyKey,
          sectorTaxonomy: evaluation.sectorTaxonomy,
          coveragePct: evaluation.coveragePct,
          missingDocs: evaluation.missingDocs,
          status: evaluation.status,
          version: 1,
          payloadJson,
        },
        secret,
      );

      const created = await this.repository.create({
        teamId: input.teamId,
        idempotencyKey: input.idempotencyKey,
        sectorTaxonomy: evaluation.sectorTaxonomy,
        coveragePct: evaluation.coveragePct,
        missingDocsJson: evaluation.missingDocs,
        status: evaluation.status,
        version: 1,
        auditChecksum,
        payloadJson,
        createdByUserId: actorUserId,
      });

      return {
        record: created,
        deduplicated: false,
        event: this.buildEvent({
          action: "created",
          record: created,
          actorUserId,
        }),
      };
    });
  }

  async updateScore(
    input: UpdateMaReadinessScoreInput,
    actorUserId: string,
  ): Promise<MaReadinessMutationResult> {
    return this.runProtected(input.teamId, async () => {
      const existing = await this.repository.findById(input.id, input.teamId);
      if (!existing) {
        throw new MaReadinessScorerError(
          404,
          "NOT_FOUND",
          "M&A readiness score record not found for this team.",
        );
      }

      if (existing.version !== input.expectedVersion) {
        throw new MaReadinessScorerError(
          409,
          "VERSION_CONFLICT",
          `Version conflict: expected ${input.expectedVersion}, current is ${existing.version}.`,
        );
      }

      const prevPayload = existing.payloadJson;
      const prevRequired = Array.isArray(prevPayload.requiredDocs)
        ? prevPayload.requiredDocs.filter(
            (item): item is string => typeof item === "string",
          )
        : undefined;
      const prevPresent = Array.isArray(prevPayload.presentDocs)
        ? prevPayload.presentDocs.filter(
            (item): item is string => typeof item === "string",
          )
        : [];
      const prevMetadata =
        prevPayload.metadata &&
        typeof prevPayload.metadata === "object" &&
        !Array.isArray(prevPayload.metadata)
          ? (prevPayload.metadata as Record<string, unknown>)
          : {};

      const shouldReevaluate =
        input.presentDocs !== undefined ||
        input.requiredDocs !== undefined ||
        input.sectorTaxonomy !== undefined;

      let sectorTaxonomy = existing.sectorTaxonomy;
      let coveragePct = existing.coveragePct;
      let missingDocs = existing.missingDocsJson;
      let status: MaReadinessStatus = input.status ?? existing.status;
      let requiredDocs = prevRequired ?? getChecklistForSector(sectorTaxonomy);
      let presentDocs = prevPresent;

      if (shouldReevaluate) {
        const evaluation = evaluateChecklistCoverage({
          sectorTaxonomy: input.sectorTaxonomy ?? existing.sectorTaxonomy,
          presentDocs: input.presentDocs ?? prevPresent,
          requiredDocs: input.requiredDocs ?? prevRequired,
        });
        sectorTaxonomy = evaluation.sectorTaxonomy;
        coveragePct = evaluation.coveragePct;
        missingDocs = evaluation.missingDocs;
        requiredDocs = evaluation.requiredDocs;
        presentDocs = evaluation.presentDocs;
        status = input.status ?? evaluation.status;
      }

      const nextVersion = existing.version + 1;
      const payloadJson: Record<string, unknown> = {
        ...prevPayload,
        featureId: FEATURE_ID,
        requiredDocs,
        presentDocs,
        thresholdPct: READY_COVERAGE_THRESHOLD_PCT,
        metadata: input.metadata
          ? { ...prevMetadata, ...input.metadata }
          : prevMetadata,
      };

      const secret = this.secretResolver();
      const auditChecksum = computeAuditChecksum(
        {
          teamId: existing.teamId,
          idempotencyKey: existing.idempotencyKey,
          sectorTaxonomy,
          coveragePct,
          missingDocs,
          status,
          version: nextVersion,
          payloadJson,
        },
        secret,
      );

      const updated = await this.repository.updateWithVersion({
        id: existing.id,
        teamId: existing.teamId,
        expectedVersion: input.expectedVersion,
        sectorTaxonomy,
        coveragePct,
        missingDocsJson: missingDocs,
        status,
        version: nextVersion,
        auditChecksum,
        payloadJson,
      });

      if (!updated) {
        throw new MaReadinessScorerError(
          409,
          "VERSION_CONFLICT",
          "Concurrent update detected; please reload and retry.",
        );
      }

      return {
        record: updated,
        event: this.buildEvent({
          action: status === "DEGRADED" ? "degraded" : "updated",
          record: updated,
          actorUserId,
        }),
      };
    });
  }

  async deleteScore(
    id: string,
    teamId: string,
    actorUserId: string,
  ): Promise<MaReadinessDeleteResult> {
    return this.runProtected(teamId, async () => {
      const existing = await this.repository.findById(id, teamId);
      if (!existing) {
        throw new MaReadinessScorerError(
          404,
          "NOT_FOUND",
          "M&A readiness score record not found for this team.",
        );
      }

      const deleted = await this.repository.deleteById(id, teamId);
      if (!deleted) {
        throw new MaReadinessScorerError(
          404,
          "NOT_FOUND",
          "M&A readiness score record not found for this team.",
        );
      }

      return {
        deleted: true,
        id,
        event: this.buildEvent({
          action: "deleted",
          record: existing,
          actorUserId,
        }),
      };
    });
  }
}
